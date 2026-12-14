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
using System.Text.RegularExpressions;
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

    /// <summary>Channel weights that fold the endpoint's layout into one mono track.</summary>
    internal sealed class Downmixer
    {
        private readonly float[] weights;

        public Downmixer(int channels, uint mask)
        {
            weights = new float[channels];
            if (channels == 1)
            {
                weights[0] = 1f;
                return;
            }
            // A plain pair is summed at half gain, the level every other tool produces.
            // Anything wider is mixed by speaker position: averaging six channels equally
            // puts the centre — where dialogue lives — about 15 dB down.
            if (channels == 2 || mask == 0)
            {
                for (int index = 0; index < channels; index++) weights[index] = 1f / channels;
                return;
            }
            uint[] positions =
            {
                0x1, 0x2, 0x4, 0x8, 0x10, 0x20, 0x40, 0x80,
                0x100, 0x200, 0x400, 0x800, 0x1000, 0x2000, 0x4000, 0x8000
            };
            float[] gain =
            {
                0.707f, 0.707f, 1f, 0f, 0.5f, 0.5f, 0.707f, 0.707f,
                0.5f, 0.5f, 0.5f, 0.5f, 0.5f, 0.5f, 0.5f, 0.5f
            };
            int channel = 0;
            for (int bit = 0; bit < positions.Length && channel < channels; bit++)
            {
                if ((mask & positions[bit]) == 0) continue;
                weights[channel++] = gain[bit];
            }
            for (; channel < channels; channel++) weights[channel] = 0.5f;
        }

        /// <summary>Mix one interleaved frame at <paramref name="offset"/> down to mono.</summary>
        public float Apply(float[] frame, int offset)
        {
            float sum = 0;
            for (int channel = 0; channel < weights.Length; channel++) sum += frame[offset + channel] * weights[channel];
            return sum;
        }
    }

    /// <summary>
    /// Streaming windowed-sinc decimator from the device rate to 16 kHz.
    ///
    /// The previous version averaged three samples and kept every third: that is a
    /// boxcar, and it let content above the 8 kHz output Nyquist back into the speech
    /// band at only about -9 dB. This keeps 96 taps and 256 fractional phases, which
    /// measures below -80 dB at 9 kHz for a 48 kHz endpoint.
    /// </summary>
    internal sealed class Resampler
    {
        private const int Taps = 96;
        private const int Phases = 256;
        /// <summary>Fraction of the output Nyquist that passes; the rest is transition.</summary>
        private const double Passband = 0.92;

        private readonly float[] table = new float[Phases * Taps];
        private readonly double ratio;
        private readonly List<float> history = new List<float>();
        private int start;
        private double read;

        public Resampler(int rateIn, int rateOut)
        {
            ratio = (double)rateIn / rateOut;
            double cutoff = ratio > 1 ? 0.5 * Passband / ratio : 0.5 * Passband;
            double half = Taps / 2.0;
            for (int phase = 0; phase < Phases; phase++)
            {
                int row = phase * Taps;
                double sum = 0;
                for (int tap = 0; tap < Taps; tap++)
                {
                    double u = tap - half + 1 - (double)phase / Phases;
                    double x = 2 * cutoff * u;
                    double sinc = x == 0 ? 1.0 : Math.Sin(Math.PI * x) / (Math.PI * x);
                    double n = (tap + 0.5) / Taps;
                    double window = 0.42 - 0.5 * Math.Cos(2 * Math.PI * n) + 0.08 * Math.Cos(4 * Math.PI * n);
                    table[row + tap] = (float)(sinc * window);
                    sum += sinc * window;
                }
                // Unity gain at DC, so the level cannot depend on the fractional phase.
                for (int tap = 0; tap < Taps; tap++) table[row + tap] = (float)(table[row + tap] / sum);
            }
            // Silence before the first sample keeps the first output at input time 0.
            for (int i = 0; i < Taps / 2; i++) history.Add(0f);
            start = -Taps / 2;
            read = 0;
        }

        /// <summary>Append <paramref name="count"/> mono samples, appending 16 kHz output.</summary>
        public void Push(float[] input, int count, List<short> output)
        {
            for (int i = 0; i < count; i++) history.Add(input[i]);
            int half = Taps / 2;
            for (;;)
            {
                int baseIndex = (int)Math.Floor(read);
                // The kernel reads [base - half + 1, base + half]; wait until it exists.
                if (baseIndex + half - start >= history.Count) break;
                int phase = (int)Math.Round((read - baseIndex) * Phases);
                if (phase >= Phases) phase = Phases - 1;
                int row = phase * Taps;
                int from = baseIndex - half + 1 - start;
                double sum = 0;
                for (int tap = 0; tap < Taps; tap++) sum += history[from + tap] * table[row + tap];
                double sample = sum * 32767.0;
                if (sample > 32767.0) sample = 32767.0;
                if (sample < -32768.0) sample = -32768.0;
                output.Add((short)Math.Round(sample));
                read += ratio;
            }
            int keep = (int)Math.Floor(read) - half + 1;
            if (keep - start > 4096)
            {
                history.RemoveRange(0, keep - start);
                start = keep;
            }
        }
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
        private readonly int bytesPerSample;
        private readonly Downmixer downmixer;
        private readonly Resampler resampler;
        private float[] raw = new float[4096];
        private float[] packet = new float[4096];
        private short[] shortBuffer = new short[0];
        private byte[] byteBuffer = new byte[0];

        public readonly int SampleRate;
        public readonly int Channels;
        public readonly int Bits;

        private CaptureDevice(IAudioClient client, IAudioCaptureClient capture, IntPtr mixFormat, bool isFloat,
            WAVEFORMATEX format, uint mask)
        {
            this.client = client;
            this.capture = capture;
            this.mixFormat = mixFormat;
            this.isFloat = isFloat;
            bytesPerSample = format.wBitsPerSample / 8;
            SampleRate = (int)format.nSamplesPerSec;
            Channels = format.nChannels;
            Bits = format.wBitsPerSample;
            downmixer = new Downmixer(Channels, mask);
            resampler = new Resampler(SampleRate, 16000);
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
            uint mask = 0;
            if (format.wFormatTag == 0xFFFE)
            {
                WAVEFORMATEXTENSIBLE extensible =
                    (WAVEFORMATEXTENSIBLE)Marshal.PtrToStructure(formatPointer, typeof(WAVEFORMATEXTENSIBLE));
                isFloat = extensible.SubFormat == IEEE_FLOAT;
                mask = extensible.dwChannelMask;
            }
            // The shared-mode mix format is 32-bit float stereo on every desktop, but a
            // device configured for 24-bit or a 5.1 layout must not be a hard failure.
            if (format.wBitsPerSample != 16 && format.wBitsPerSample != 24 && format.wBitsPerSample != 32)
                throw new NotSupportedException("unsupported sample size: " + format.wBitsPerSample + " bits");
            if (isFloat && format.wBitsPerSample != 32)
                throw new NotSupportedException("floating-point samples must be 32 bits, got " + format.wBitsPerSample);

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

            return new CaptureDevice(audio, captureClient, formatPointer, isFloat, format, mask);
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
            if (packet.Length < frames) packet = new float[frames];
            if (silent)
            {
                Array.Clear(packet, 0, frames);
            }
            else
            {
                ReadFrames(data, frames);
                for (int i = 0; i < frames; i++) packet[i] = downmixer.Apply(raw, i * Channels);
            }
            resampler.Push(packet, frames, output);
        }

        /// <summary>Decode one interleaved packet from the device into <see cref="raw"/>.</summary>
        private void ReadFrames(IntPtr data, int frames)
        {
            int values = frames * Channels;
            if (raw.Length < values) raw = new float[values];
            if (bytesPerSample == 4 && isFloat)
            {
                Marshal.Copy(data, raw, 0, values);
                return;
            }
            if (bytesPerSample == 2)
            {
                if (shortBuffer.Length < values) shortBuffer = new short[values];
                Marshal.Copy(data, shortBuffer, 0, values);
                for (int i = 0; i < values; i++) raw[i] = shortBuffer[i] / 32768f;
                return;
            }
            int bytes = values * bytesPerSample;
            if (byteBuffer.Length < bytes) byteBuffer = new byte[bytes];
            Marshal.Copy(data, byteBuffer, 0, bytes);
            if (bytesPerSample == 3)
            {
                for (int i = 0; i < values; i++)
                {
                    int at = i * 3;
                    int value = byteBuffer[at] | (byteBuffer[at + 1] << 8) | (byteBuffer[at + 2] << 16);
                    // Sign-extend the 24-bit two's complement value.
                    if ((value & 0x800000) != 0) value |= unchecked((int)0xFF000000);
                    raw[i] = value / 8388608f;
                }
                return;
            }
            for (int i = 0; i < values; i++)
            {
                int at = i * 4;
                int value = byteBuffer[at] | (byteBuffer[at + 1] << 8) | (byteBuffer[at + 2] << 16) |
                    (byteBuffer[at + 3] << 24);
                raw[i] = (float)(value / 2147483648.0);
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
        private readonly int port;
        private readonly string token;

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

        public AudioServer(int port, string token)
        {
            listener = new TcpListener(IPAddress.Loopback, port);
            this.port = port;
            this.token = token ?? "";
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

        private static bool SecureEquals(string left, string right)
        {
            if (string.IsNullOrEmpty(left) || string.IsNullOrEmpty(right)) return false;
            byte[] a = Encoding.UTF8.GetBytes(left);
            byte[] b = Encoding.UTF8.GetBytes(right);
            if (a.Length != b.Length) return false;
            int difference = 0;
            for (int i = 0; i < a.Length; i++) difference |= a[i] ^ b[i];
            return difference == 0;
        }

        private static bool OriginAllowed(string origin)
        {
            if (origin == null) return false;
            if (origin.StartsWith("dsh-app://", StringComparison.Ordinal)) return true;
            return Regex.IsMatch(origin, @"^https?://(?:127\.0\.0\.1|localhost|\[::1\]):\d+$");
        }

        private static string QueryToken(string target)
        {
            int query = target.IndexOf('?');
            if (query < 0) return "";
            foreach (string pair in target.Substring(query + 1).Split('&'))
            {
                int equals = pair.IndexOf('=');
                if (equals <= 0) continue;
                if (Uri.UnescapeDataString(pair.Substring(0, equals)) != "token") continue;
                return Uri.UnescapeDataString(pair.Substring(equals + 1));
            }
            return "";
        }

        private static void Reject(NetworkStream stream, string status)
        {
            byte[] response = Encoding.ASCII.GetBytes(
                "HTTP/1.1 " + status + "\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
            try { stream.Write(response, 0, response.Length); } catch { }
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
                string requestLine = request == null ? "" : request.Split(new string[] { "\r\n" }, StringSplitOptions.None)[0];
                string[] parts = requestLine.Split(new char[] { ' ' }, StringSplitOptions.RemoveEmptyEntries);
                string target = parts.Length == 3 ? parts[1] : "";
                int query = target.IndexOf('?');
                string path = query >= 0 ? target.Substring(0, query) : target;
                bool valid = parts.Length == 3 && parts[0] == "GET" && path == "/audio"
                    && SecureEquals(QueryToken(target), token);
                string host = HeaderValue(request ?? "", "Host");
                string origin = HeaderValue(request ?? "", "Origin");
                string upgrade = HeaderValue(request ?? "", "Upgrade");
                valid = valid
                    && (host == "127.0.0.1:" + port || host == "localhost:" + port)
                    && OriginAllowed(origin)
                    && string.Equals(upgrade, "websocket", StringComparison.OrdinalIgnoreCase)
                    && key != null;
                if (!valid)
                {
                    Reject(stream, path != "/audio" ? "404 Not Found" : "403 Forbidden");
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
            string token = "";
            bool debug = false;
            bool selftest = false;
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
                else if (args[i] == "--token" && i + 1 < args.Length)
                {
                    token = args[++i];
                }
                else if (args[i] == "--debug")
                {
                    debug = true;
                }
                else if (args[i] == "--selftest")
                {
                    selftest = true;
                }
            }

            // Offline check of the resampler and the downmix: no device, no engine, no
            // socket. It is what makes the DSP testable on a machine with no speakers.
            if (selftest) return SelfTest.Run() ? 0 : 1;
            if (token.Length == 0)
            {
                Console.Error.WriteLine("system audio: --token is required");
                return 2;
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
                    AudioServer server = new AudioServer(port, token);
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

    /// <summary>
    /// Offline checks for the capture DSP. `SystemAudio.exe --selftest` needs no audio
    /// device, no engine and no socket, so the resampler's passband and its rejection
    /// above the output Nyquist are verifiable on any machine.
    /// </summary>
    internal static class SelfTest
    {
        public static bool Run()
        {
            bool ok = true;
            ok &= Passband(48000, 1000, 0.5);
            ok &= Passband(44100, 1000, 0.5);
            ok &= Rejection(48000, 9000, 0.0158);
            ok &= Rejection(44100, 10000, 0.0158);
            ok &= Dc(48000, 0.25);
            ok &= Mix();
            return ok;
        }

        private static bool Report(string name, bool passed, string detail)
        {
            Console.WriteLine((passed ? "ok    " : "FAIL  ") + name + "  " + detail);
            return passed;
        }

        /// <summary>Run one tone (or a DC level when <paramref name="tone"/> is 0) for N seconds.</summary>
        private static List<short> Tone(int rate, double tone, double amplitude, int seconds)
        {
            Resampler resampler = new Resampler(rate, 16000);
            List<short> output = new List<short>(16000 * seconds + 16000);
            const int block = 480;
            float[] buffer = new float[block];
            int total = rate * seconds;
            for (int at = 0; at < total; at += block)
            {
                int size = Math.Min(block, total - at);
                for (int i = 0; i < size; i++)
                {
                    double value = tone == 0 ? amplitude : amplitude * Math.Sin(2 * Math.PI * tone * (at + i) / rate);
                    buffer[i] = (float)value;
                }
                resampler.Push(buffer, size, output);
            }
            return output;
        }

        /// <summary>Amplitude of a 16 kHz sine from its RMS over a long window.</summary>
        private static double Amplitude(List<short> samples, int from, int count)
        {
            double sum = 0;
            for (int i = 0; i < count; i++)
            {
                double value = samples[from + i] / 32768.0;
                sum += value * value;
            }
            return Math.Sqrt(sum / count) * Math.Sqrt(2);
        }

        private static bool Passband(int rate, double tone, double amplitude)
        {
            List<short> output = Tone(rate, tone, amplitude, 2);
            double measured = Amplitude(output, 2000, 20000);
            return Report(rate + " Hz passband", Math.Abs(measured - amplitude) < 0.005,
                "amplitude " + measured.ToString("F4") + ", want " + amplitude.ToString("F2"));
        }

        private static bool Rejection(int rate, double tone, double limit)
        {
            List<short> output = Tone(rate, tone, 0.5, 2);
            double measured = Amplitude(output, 2000, 20000);
            return Report(rate + " Hz alias rejection", measured < limit,
                "amplitude " + measured.ToString("F5") + ", want below " + limit.ToString("F4"));
        }

        private static bool Dc(int rate, double level)
        {
            List<short> output = Tone(rate, 0, level, 1);
            double measured = output[output.Count - 1] / 32768.0;
            return Report(rate + " Hz DC gain", Math.Abs(measured - level) < 0.001,
                measured.ToString("F5") + ", want " + level.ToString("F2"));
        }

        private static bool Mix()
        {
            Downmixer stereo = new Downmixer(2, 0x3);
            float stereoValue = stereo.Apply(new float[] { 0.5f, 0.5f }, 0);
            Downmixer surround = new Downmixer(6, 0x3F);
            float centreValue = surround.Apply(new float[] { 0f, 0f, 0.5f, 0f, 0f, 0f }, 0);
            bool ok = true;
            ok &= Report("stereo downmix", Math.Abs(stereoValue - 0.5f) < 1e-4, stereoValue.ToString("F4") + ", want 0.5000");
            ok &= Report("5.1 centre kept", Math.Abs(centreValue - 0.5f) < 1e-4, centreValue.ToString("F4") + ", want 0.5000");
            return ok;
        }
    }
}
