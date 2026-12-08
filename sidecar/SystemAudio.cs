// System-audio sidecar for dsh-meeting: captures the default render device
// (WASAPI loopback), resamples it to 16 kHz mono PCM16, and streams it over a
// loopback-only WebSocket for the meeting page to mix with the microphone.
//
// Spawned by the engine only when the remoteMeeting setting is on; the client
// and engine keep the same single-stream /ingest contract either way.
//
// Build with tools/release.ps1 (or the csc command in the README).

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;

namespace MeetingSystemAudio
{
    internal enum EDataFlow
    {
        eRender = 0,
        eCapture = 1,
        eAll = 2
    }

    internal enum ERole
    {
        eConsole = 0,
        eMultimedia = 1,
        eCommunications = 2
    }

    [Flags]
    internal enum AudioClientStreamFlags : uint
    {
        None = 0,
        Loopback = 0x00020000
    }

    internal enum AudioClientShareMode
    {
        Shared = 0,
        Exclusive = 1
    }

    [Flags]
    internal enum AudioClientBufferFlags
    {
        None = 0,
        DataDiscontinuity = 1,
        Silent = 2,
        TimestampError = 4
    }

    [StructLayout(LayoutKind.Sequential, Pack = 2)]
    internal struct WAVEFORMATEX
    {
        public ushort wFormatTag;
        public ushort nChannels;
        public uint nSamplesPerSec;
        public uint nAvgBytesPerSec;
        public ushort nBlockAlign;
        public ushort wBitsPerSample;
        public ushort cbSize;
    }

    [StructLayout(LayoutKind.Sequential, Pack = 2)]
    internal struct WAVEFORMATEXTENSIBLE
    {
        public WAVEFORMATEX Format;
        public ushort wValidBitsPerSample;
        public uint dwChannelMask;
        public Guid SubFormat;
    }

    [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
    internal class MMDeviceEnumerator
    {
    }

    [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IMMDeviceEnumerator
    {
        int EnumAudioEndpoints(EDataFlow dataFlow, int stateMask, out IntPtr devices);
        int GetDefaultAudioEndpoint(EDataFlow dataFlow, ERole role, out IMMDevice device);
    }

    [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IMMDevice
    {
        int Activate(ref Guid iid, int clsCtx, IntPtr activationParams, [MarshalAs(UnmanagedType.IUnknown)] out object iface);
        int OpenPropertyStore(int access, out IntPtr store);
        int GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
        int GetState(out int state);
    }

    [ComImport, Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IAudioClient
    {
        int Initialize(AudioClientShareMode shareMode, AudioClientStreamFlags streamFlags, long bufferDuration, long periodicity, IntPtr format, IntPtr sessionGuid);
        int GetBufferSize(out uint frames);
        int GetStreamLatency(out long latency);
        int GetCurrentPadding(out uint padding);
        int IsFormatSupported(AudioClientShareMode shareMode, IntPtr format, out IntPtr closest);
        int GetMixFormat(out IntPtr format);
        int GetDevicePeriod(out long defaultPeriod, out long minimumPeriod);
        int Start();
        int Stop();
        int Reset();
        int SetEventHandle(IntPtr handle);
        int GetService(ref Guid iid, [MarshalAs(UnmanagedType.IUnknown)] out object service);
    }

    [ComImport, Guid("C8ADBD64-E71E-48a0-A4DE-185C395CD317"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IAudioCaptureClient
    {
        int GetBuffer(out IntPtr data, out uint frames, out AudioClientBufferFlags flags, out ulong devicePosition, out ulong qpcPosition);
        int ReleaseBuffer(uint frames);
        int GetNextPacketSize(out uint frames);
    }

    /// <summary>WASAPI loopback capture resampled to 16 kHz mono PCM16.</summary>
    internal sealed class CaptureDevice : IDisposable
    {
        private const int CLSCTX_ALL = 23;
        private const long BUFFER_DURATION = 10000000;
        private static readonly Guid IEEE_FLOAT = new Guid("00000003-0000-0010-8000-00aa00389b71");

        private readonly IAudioClient client;
        private readonly IAudioCaptureClient capture;
        private readonly IntPtr mixFormat;
        private readonly bool isFloat;
        private readonly double ratio;
        private double phase;
        private double sum;
        private int count;

        public readonly int SampleRate;
        public readonly int Channels;
        public readonly int Bits;

        private CaptureDevice(IAudioClient client, IAudioCaptureClient capture, IntPtr mixFormat, bool isFloat,
            WAVEFORMATEX format)
        {
            this.client = client;
            this.capture = capture;
            this.mixFormat = mixFormat;
            this.isFloat = isFloat;
            SampleRate = (int)format.nSamplesPerSec;
            Channels = format.nChannels;
            Bits = format.wBitsPerSample;
            ratio = SampleRate / 16000.0;
        }

        public static CaptureDevice Open()
        {
            IMMDeviceEnumerator enumerator = (IMMDeviceEnumerator)new MMDeviceEnumerator();
            IMMDevice device;
            int hr = enumerator.GetDefaultAudioEndpoint(EDataFlow.eRender, ERole.eMultimedia, out device);
            if (hr != 0) throw Marshal.GetExceptionForHR(hr);

            Guid audioClientIid = typeof(IAudioClient).GUID;
            object audioObject;
            hr = device.Activate(ref audioClientIid, CLSCTX_ALL, IntPtr.Zero, out audioObject);
            if (hr != 0) throw Marshal.GetExceptionForHR(hr);
            IAudioClient audio = (IAudioClient)audioObject;

            IntPtr formatPointer;
            hr = audio.GetMixFormat(out formatPointer);
            if (hr != 0) throw Marshal.GetExceptionForHR(hr);

            WAVEFORMATEX format = (WAVEFORMATEX)Marshal.PtrToStructure(formatPointer, typeof(WAVEFORMATEX));
            bool isFloat = format.wFormatTag == 3;
            if (format.wFormatTag == 0xFFFE)
            {
                WAVEFORMATEXTENSIBLE extensible =
                    (WAVEFORMATEXTENSIBLE)Marshal.PtrToStructure(formatPointer, typeof(WAVEFORMATEXTENSIBLE));
                isFloat = extensible.SubFormat == IEEE_FLOAT;
            }
            if (format.wBitsPerSample != 16 && format.wBitsPerSample != 32)
                throw new NotSupportedException("unsupported sample size: " + format.wBitsPerSample + " bits");
            if (format.wBitsPerSample == 32 && !isFloat)
                throw new NotSupportedException("32-bit PCM is not supported; expected 32-bit float");

            hr = audio.Initialize(AudioClientShareMode.Shared, AudioClientStreamFlags.Loopback,
                BUFFER_DURATION, 0, formatPointer, IntPtr.Zero);
            if (hr != 0) throw Marshal.GetExceptionForHR(hr);

            Guid captureIid = typeof(IAudioCaptureClient).GUID;
            object captureObject;
            hr = audio.GetService(ref captureIid, out captureObject);
            if (hr != 0) throw Marshal.GetExceptionForHR(hr);
            IAudioCaptureClient captureClient = (IAudioCaptureClient)captureObject;

            hr = audio.Start();
            if (hr != 0) throw Marshal.GetExceptionForHR(hr);

            return new CaptureDevice(audio, captureClient, formatPointer, isFloat, format);
        }

        /// <summary>Drains available packets and appends 16 kHz mono samples.</summary>
        public int Read(List<short> output)
        {
            int inputFrames = 0;
            while (true)
            {
                uint packet;
                int hr = capture.GetNextPacketSize(out packet);
                if (hr != 0) throw Marshal.GetExceptionForHR(hr);
                if (packet == 0) break;

                IntPtr data;
                uint frames;
                AudioClientBufferFlags flags;
                ulong devicePosition;
                ulong qpcPosition;
                hr = capture.GetBuffer(out data, out frames, out flags, out devicePosition, out qpcPosition);
                if (hr != 0) throw Marshal.GetExceptionForHR(hr);

                if (frames > 0)
                {
                    Convert(data, (int)frames, (flags & AudioClientBufferFlags.Silent) != 0, output);
                    inputFrames += (int)frames;
                }
                capture.ReleaseBuffer(frames);
            }
            return inputFrames;
        }

        private void Convert(IntPtr data, int frames, bool silent, List<short> output)
        {
            float[] floats = null;
            short[] shorts = null;
            if (!silent)
            {
                int values = frames * Channels;
                if (isFloat)
                {
                    floats = new float[values];
                    Marshal.Copy(data, floats, 0, values);
                }
                else
                {
                    shorts = new short[values];
                    Marshal.Copy(data, shorts, 0, values);
                }
            }

            for (int i = 0; i < frames; i++)
            {
                double value = 0;
                if (floats != null)
                {
                    for (int channel = 0; channel < Channels; channel++) value += floats[i * Channels + channel];
                    value /= Channels;
                }
                else if (shorts != null)
                {
                    for (int channel = 0; channel < Channels; channel++) value += shorts[i * Channels + channel] / 32768.0;
                    value /= Channels;
                }

                sum += value;
                count++;
                phase += 1.0;
                if (phase >= ratio)
                {
                    phase -= ratio;
                    double sample = (sum / count) * 32767.0;
                    sum = 0;
                    count = 0;
                    if (sample > 32767.0) sample = 32767.0;
                    if (sample < -32768.0) sample = -32768.0;
                    output.Add((short)sample);
                }
            }
        }

        public void Dispose()
        {
            try { client.Stop(); } catch { }
            if (mixFormat != IntPtr.Zero) Marshal.FreeCoTaskMem(mixFormat);
            if (capture != null) Marshal.ReleaseComObject(capture);
            if (client != null) Marshal.ReleaseComObject(client);
        }
    }

    /// <summary>Loopback-only WebSocket server that broadcasts PCM frames.</summary>
    internal sealed class AudioServer
    {
        private const string WebSocketGuid = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

        private readonly TcpListener listener;
        private readonly List<Client> clients = new List<Client>();
        private readonly object gate = new object();

        private sealed class Client
        {
            public TcpClient Tcp;
            public NetworkStream Stream;
            public readonly object SendLock = new object();

            public bool Send(byte[] payload)
            {
                lock (SendLock)
                {
                    try
                    {
                        byte[] header;
                        if (payload.Length < 126)
                        {
                            header = new byte[] { 0x82, (byte)payload.Length };
                        }
                        else if (payload.Length <= 65535)
                        {
                            header = new byte[] { 0x82, 126, (byte)(payload.Length >> 8), (byte)(payload.Length & 0xFF) };
                        }
                        else
                        {
                            header = new byte[] { 0x82, 127,
                                (byte)((long)payload.Length >> 56), (byte)((long)payload.Length >> 48),
                                (byte)((long)payload.Length >> 40), (byte)((long)payload.Length >> 32),
                                (byte)((long)payload.Length >> 24), (byte)((long)payload.Length >> 16),
                                (byte)((long)payload.Length >> 8), (byte)payload.Length };
                        }
                        Stream.Write(header, 0, header.Length);
                        Stream.Write(payload, 0, payload.Length);
                        return true;
                    }
                    catch
                    {
                        return false;
                    }
                }
            }
        }

        public AudioServer(int port)
        {
            listener = new TcpListener(IPAddress.Loopback, port);
        }

        public void Start()
        {
            listener.Start();
            Thread thread = new Thread(AcceptLoop);
            thread.IsBackground = true;
            thread.Start();
        }

        private void AcceptLoop()
        {
            while (true)
            {
                TcpClient tcp;
                try { tcp = listener.AcceptTcpClient(); }
                catch { return; }
                ThreadPool.QueueUserWorkItem(delegate { Handshake(tcp); });
            }
        }

        private void Handshake(TcpClient tcp)
        {
            try
            {
                tcp.NoDelay = true;
                NetworkStream stream = tcp.GetStream();
                stream.ReadTimeout = 5000;
                string request = ReadHeaders(stream);
                string key = request == null ? null : HeaderValue(request, "Sec-WebSocket-Key");
                if (key == null)
                {
                    tcp.Close();
                    return;
                }

                string accept;
                using (SHA1 sha1 = SHA1.Create())
                {
                    accept = Convert.ToBase64String(sha1.ComputeHash(Encoding.ASCII.GetBytes(key + WebSocketGuid)));
                }
                string response = "HTTP/1.1 101 Switching Protocols\r\n"
                    + "Upgrade: websocket\r\n"
                    + "Connection: Upgrade\r\n"
                    + "Sec-WebSocket-Accept: " + accept + "\r\n\r\n";
                byte[] bytes = Encoding.ASCII.GetBytes(response);
                stream.Write(bytes, 0, bytes.Length);
                stream.ReadTimeout = Timeout.Infinite;

                Client client = new Client();
                client.Tcp = tcp;
                client.Stream = stream;
                lock (gate) clients.Add(client);

                // Drain inbound frames so a close does not stall the peer; we
                // send nothing back and only need the socket to stay healthy.
                Thread drain = new Thread(new ThreadStart(delegate { Drain(client); }));
                drain.IsBackground = true;
                drain.Start();
            }
            catch
            {
                try { tcp.Close(); } catch { }
            }
        }

        public int Count
        {
            get
            {
                lock (gate) return clients.Count;
            }
        }

        private static void Drain(Client client)
        {
            byte[] buffer = new byte[256];
            try
            {
                while (true)
                {
                    int read = client.Stream.Read(buffer, 0, buffer.Length);
                    if (read <= 0) break;
                }
            }
            catch { }
            finally
            {
                try { client.Tcp.Close(); } catch { }
            }
        }

        public void Broadcast(byte[] payload)
        {
            Client[] snapshot;
            lock (gate) snapshot = clients.ToArray();
            foreach (Client client in snapshot)
            {
                if (client.Send(payload)) continue;
                lock (gate) clients.Remove(client);
                try { client.Tcp.Close(); } catch { }
            }
        }

        private static string ReadHeaders(NetworkStream stream)
        {
            byte[] buffer = new byte[2048];
            StringBuilder builder = new StringBuilder();
            while (builder.Length < 16384)
            {
                int read = stream.Read(buffer, 0, buffer.Length);
                if (read <= 0) return null;
                builder.Append(Encoding.ASCII.GetString(buffer, 0, read));
                if (builder.ToString().IndexOf("\r\n\r\n", StringComparison.Ordinal) >= 0) break;
            }
            return builder.ToString();
        }

        private static string HeaderValue(string request, string name)
        {
            string[] lines = request.Split(new string[] { "\r\n" }, StringSplitOptions.None);
            foreach (string line in lines)
            {
                int colon = line.IndexOf(':');
                if (colon <= 0) continue;
                if (string.Equals(line.Substring(0, colon).Trim(), name, StringComparison.OrdinalIgnoreCase))
                    return line.Substring(colon + 1).Trim();
            }
            return null;
        }
    }

    internal static class Program
    {
        private const int FRAME_SAMPLES = 320; // 20 ms at 16 kHz

        [STAThread]
        private static int Main(string[] args)
        {
            int port = 41872;
            int enginePort = 0;
            bool debug = false;
            for (int i = 0; i < args.Length; i++)
            {
                if (args[i] == "--port" && i + 1 < args.Length)
                {
                    port = int.Parse(args[++i]);
                }
                else if (args[i] == "--engine-port" && i + 1 < args.Length)
                {
                    enginePort = int.Parse(args[++i]);
                }
                else if (args[i] == "--debug")
                {
                    debug = true;
                }
            }

            // Orphan guard: the engine may be terminated without stopping the
            // meeting first. Exit shortly after /health stops answering so the
            // fixed WebSocket port is free for the next engine.
            if (enginePort > 0)
            {
                Thread watchdog = new Thread(new ThreadStart(delegate { WatchEngine(enginePort); }));
                watchdog.IsBackground = true;
                watchdog.Start();
            }

            try
            {
                using (CaptureDevice capture = CaptureDevice.Open())
                {
                    AudioServer server = new AudioServer(port);
                    server.Start();
                    Console.WriteLine("system audio: 127.0.0.1:" + port + " (" + capture.SampleRate
                        + " Hz, " + capture.Channels + " ch, " + capture.Bits + "-bit)");

                    List<short> samples = new List<short>(4096);
                    List<short> frame = new List<short>(FRAME_SAMPLES);
                    Stopwatch report = Stopwatch.StartNew();
                    long totalSamples = 0;
                    long totalFrames = 0;
                    while (true)
                    {
                        samples.Clear();
                        capture.Read(samples);
                        totalSamples += samples.Count;
                        for (int i = 0; i < samples.Count; i++)
                        {
                            frame.Add(samples[i]);
                            if (frame.Count >= FRAME_SAMPLES)
                            {
                                server.Broadcast(Encode(frame));
                                frame.Clear();
                                totalFrames++;
                            }
                        }
                        if (debug && report.ElapsedMilliseconds >= 1000)
                        {
                            Console.WriteLine("samples=" + totalSamples + " frames=" + totalFrames + " clients=" + server.Count);
                            report.Restart();
                        }
                        Thread.Sleep(10);
                    }
                }
            }
            catch (Exception error)
            {
                Console.Error.WriteLine("system audio failed: " + error.Message);
                return 1;
            }
        }

        private static void WatchEngine(int enginePort)
        {
            int failures = 0;
            while (true)
            {
                // The engine blocks its event loop while it loads speech models,
                // so tolerate a long gap before assuming it is gone.
                Thread.Sleep(2000);
                try
                {
                    HttpWebRequest request = (HttpWebRequest)WebRequest.Create(
                        "http://127.0.0.1:" + enginePort + "/health");
                    request.Proxy = null;
                    request.Timeout = 2000;
                    using (HttpWebResponse response = (HttpWebResponse)request.GetResponse())
                    {
                        if ((int)response.StatusCode == 200)
                        {
                            failures = 0;
                            continue;
                        }
                    }
                    failures++;
                }
                catch
                {
                    failures++;
                }
                if (failures >= 5) Environment.Exit(0);
            }
        }

        private static byte[] Encode(List<short> samples)
        {
            byte[] payload = new byte[samples.Count * 2];
            for (int i = 0; i < samples.Count; i++)
            {
                payload[i * 2] = (byte)(samples[i] & 0xFF);
                payload[i * 2 + 1] = (byte)((samples[i] >> 8) & 0xFF);
            }
            return payload;
        }
    }
}
