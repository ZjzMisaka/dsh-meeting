// WASAPI loopback capture spike for dsh-meeting.
//
// Captures the default render device (what the computer plays) as the meeting
// audio, resamples it to 16 kHz mono PCM16, writes a WAV, and reports how the
// captured duration tracks the wall clock. With --mic it captures the default
// microphone through the same path so the two clocks can be compared.
//
// This is a spike: it does not stream live yet. Feed the WAV to the engine with
// `node tools/send-wav.js <wav>` to check transcription end to end.
//
// Build with tools/loopback-spike/build.ps1 (csc 4.x, C# 5 syntax).

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;

namespace LoopbackSpike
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
        // Slot order matters: EnumAudioEndpoints must stay first.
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

    /// <summary>One WASAPI capture stream (loopback render or ordinary microphone).</summary>
    internal sealed class CaptureDevice : IDisposable
    {
        private const int CLSCTX_ALL = 23;
        private const long BUFFER_DURATION = 10000000; // 1 s, 100-ns units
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
        public readonly string DeviceId;
        public readonly bool IsLoopback;

        private CaptureDevice(IAudioClient client, IAudioCaptureClient capture, IntPtr mixFormat, bool isFloat,
            WAVEFORMATEX format, string deviceId, bool loopback)
        {
            this.client = client;
            this.capture = capture;
            this.mixFormat = mixFormat;
            this.isFloat = isFloat;
            SampleRate = (int)format.nSamplesPerSec;
            Channels = format.nChannels;
            Bits = format.wBitsPerSample;
            DeviceId = deviceId;
            IsLoopback = loopback;
            ratio = SampleRate / 16000.0;
        }

        public static CaptureDevice Open(EDataFlow flow, ERole role, bool loopback)
        {
            IMMDeviceEnumerator enumerator = (IMMDeviceEnumerator)new MMDeviceEnumerator();
            IMMDevice device;
            int hr = enumerator.GetDefaultAudioEndpoint(flow, role, out device);
            if (hr != 0) throw Marshal.GetExceptionForHR(hr);

            string deviceId;
            device.GetId(out deviceId);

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

            AudioClientStreamFlags flags = loopback ? AudioClientStreamFlags.Loopback : AudioClientStreamFlags.None;
            hr = audio.Initialize(AudioClientShareMode.Shared, flags, BUFFER_DURATION, 0, formatPointer, IntPtr.Zero);
            if (hr != 0) throw Marshal.GetExceptionForHR(hr);

            Guid captureIid = typeof(IAudioCaptureClient).GUID;
            object captureObject;
            hr = audio.GetService(ref captureIid, out captureObject);
            if (hr != 0) throw Marshal.GetExceptionForHR(hr);
            IAudioCaptureClient captureClient = (IAudioCaptureClient)captureObject;

            hr = audio.Start();
            if (hr != 0) throw Marshal.GetExceptionForHR(hr);

            return new CaptureDevice(audio, captureClient, formatPointer, isFloat, format, deviceId, loopback);
        }

        /// <summary>Drains all packets currently available and appends 16 kHz mono samples.</summary>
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

        /// <summary>Downmix to mono and box-resample to 16 kHz, keeping phase across packets.</summary>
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

        public string Describe()
        {
            return string.Format("{0} Hz, {1} ch, {2}-bit {3}{4}  id={5}",
                SampleRate, Channels, Bits, isFloat ? "float" : "pcm",
                IsLoopback ? " (loopback)" : "", ShortId(DeviceId));
        }

        private static string ShortId(string id)
        {
            if (string.IsNullOrEmpty(id)) return "(unknown)";
            return id.Length <= 70 ? id : id.Substring(0, 67) + "...";
        }

        public void Dispose()
        {
            try { client.Stop(); } catch { }
            if (mixFormat != IntPtr.Zero) Marshal.FreeCoTaskMem(mixFormat);
            if (capture != null) Marshal.ReleaseComObject(capture);
            if (client != null) Marshal.ReleaseComObject(client);
        }
    }

    /// <summary>Minimal 16-bit PCM WAV writer.</summary>
    internal sealed class WavWriter : IDisposable
    {
        private readonly FileStream stream;
        private readonly BinaryWriter writer;
        private long dataBytes;

        public WavWriter(string path, int sampleRate, int channels)
        {
            stream = new FileStream(path, FileMode.Create, FileAccess.Write, FileShare.Read);
            writer = new BinaryWriter(stream);
            writer.Write(new byte[] { (byte)'R', (byte)'I', (byte)'F', (byte)'F' });
            writer.Write(0); // patched on dispose
            writer.Write(new byte[] { (byte)'W', (byte)'A', (byte)'V', (byte)'E' });
            writer.Write(new byte[] { (byte)'f', (byte)'m', (byte)'t', (byte)' ' });
            writer.Write(16);
            writer.Write((short)1); // PCM
            writer.Write((short)channels);
            writer.Write(sampleRate);
            writer.Write(sampleRate * channels * 2);
            writer.Write((short)(channels * 2));
            writer.Write((short)16);
            writer.Write(new byte[] { (byte)'d', (byte)'a', (byte)'t', (byte)'a' });
            writer.Write(0); // patched on dispose
        }

        public void Write(List<short> samples)
        {
            for (int i = 0; i < samples.Count; i++) writer.Write(samples[i]);
            dataBytes += samples.Count * 2L;
        }

        public void Dispose()
        {
            try
            {
                writer.Flush();
                stream.Seek(4, SeekOrigin.Begin);
                writer.Write((uint)(36 + dataBytes));
                stream.Seek(40, SeekOrigin.Begin);
                writer.Write((uint)dataBytes);
                writer.Flush();
            }
            finally
            {
                writer.Close();
                stream.Close();
            }
        }
    }

    internal static class Program
    {
        [STAThread]
        private static int Main(string[] args)
        {
            int seconds = 30;
            string outDir = "loopback-spike-out";
            bool withMic = false;
            bool list = false;

            for (int i = 0; i < args.Length; i++)
            {
                switch (args[i])
                {
                    case "--seconds":
                        if (i + 1 >= args.Length) return Usage();
                        seconds = int.Parse(args[++i]);
                        break;
                    case "--out":
                        if (i + 1 >= args.Length) return Usage();
                        outDir = args[++i];
                        break;
                    case "--mic":
                        withMic = true;
                        break;
                    case "--list":
                        list = true;
                        break;
                    default:
                        return Usage();
                }
            }

            try
            {
                if (list) return ListDevices();
                if (seconds <= 0) return Usage();

                Directory.CreateDirectory(outDir);
                string renderPath = Path.Combine(outDir, "loopback-16k.wav");
                string micPath = Path.Combine(outDir, "mic-16k.wav");

                using (CaptureDevice render = CaptureDevice.Open(EDataFlow.eRender, ERole.eMultimedia, true))
                using (WavWriter renderWav = new WavWriter(renderPath, 16000, 1))
                {
                    Console.WriteLine("loopback: " + render.Describe());

                    CaptureDevice mic = null;
                    WavWriter micWav = null;
                    try
                    {
                        if (withMic)
                        {
                            mic = CaptureDevice.Open(EDataFlow.eCapture, ERole.eMultimedia, false);
                            micWav = new WavWriter(micPath, 16000, 1);
                            Console.WriteLine("mic     : " + mic.Describe());
                        }
                        Run(seconds, render, renderWav, mic, micWav);
                    }
                    finally
                    {
                        if (micWav != null) micWav.Dispose();
                        if (mic != null) mic.Dispose();
                    }
                }

                Console.WriteLine();
                Console.WriteLine("wrote " + renderPath);
                if (withMic) Console.WriteLine("wrote " + micPath);
                Console.WriteLine("next: node tools/send-wav.js \"" + renderPath + "\"");
                return 0;
            }
            catch (Exception error)
            {
                Console.Error.WriteLine("loopback spike failed: " + error.Message);
                return 1;
            }
        }

        private static int ListDevices()
        {
            using (CaptureDevice render = CaptureDevice.Open(EDataFlow.eRender, ERole.eMultimedia, true))
            using (CaptureDevice mic = CaptureDevice.Open(EDataFlow.eCapture, ERole.eMultimedia, false))
            {
                Console.WriteLine("loopback: " + render.Describe());
                Console.WriteLine("mic     : " + mic.Describe());
            }
            return 0;
        }

        private static void Run(int seconds, CaptureDevice render, WavWriter renderWav, CaptureDevice mic, WavWriter micWav)
        {
            Stopwatch clock = Stopwatch.StartNew();
            List<short> renderSamples = new List<short>(4096);
            List<short> micSamples = new List<short>(4096);
            long renderTotal = 0;
            long micTotal = 0;
            int nextReport = 5;

            while (clock.Elapsed.TotalSeconds < seconds)
            {
                renderSamples.Clear();
                render.Read(renderSamples);
                renderWav.Write(renderSamples);
                renderTotal += renderSamples.Count;

                if (mic != null)
                {
                    micSamples.Clear();
                    mic.Read(micSamples);
                    micWav.Write(micSamples);
                    micTotal += micSamples.Count;
                }

                if (clock.Elapsed.TotalSeconds >= nextReport)
                {
                    Report(clock, renderTotal, micTotal, mic != null);
                    nextReport += 5;
                }

                Thread.Sleep(10);
            }
            Report(clock, renderTotal, micTotal, mic != null);
        }

        private static void Report(Stopwatch clock, long renderTotal, long micTotal, bool withMic)
        {
            double wall = clock.Elapsed.TotalSeconds;
            double loopback = renderTotal / 16000.0;
            string line = string.Format("t={0,7:F1}s  loopback={1,8:F2}s  drift={2,6:F0}ms",
                wall, loopback, (loopback - wall) * 1000.0);
            if (withMic)
            {
                line += string.Format("  mic={0,8:F2}s  rel={1,6:F0}ms", micTotal / 16000.0, (micTotal - renderTotal) / 16.0);
            }
            Console.WriteLine(line);
        }

        private static int Usage()
        {
            Console.Error.WriteLine("usage: LoopbackSpike.exe [--list] [--seconds N] [--mic] [--out DIR]");
            return 2;
        }
    }
}
