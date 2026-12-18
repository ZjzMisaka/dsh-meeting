using System;
using System.Collections.Generic;
using System.Globalization;
using System.Net;
using System.IO;
using System.Net.Http;
using System.Net.WebSockets;
using System.Threading.Tasks;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Documents;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Media.Effects;
using System.Windows.Threading;

/// <summary>Caption text pushed by the meeting engine.</summary>
public class Caption
{
    public int seq { get; set; }
    public string id { get; set; }
    public double t0 { get; set; }
    public double t1 { get; set; }
    public string text { get; set; }
    public string lang { get; set; }
    public string translation { get; set; }
    public Dictionary<string, string> translations { get; set; }
    public AiCorrection ai { get; set; }
    public VoiceMatch voiceMatch { get; set; }
}

public class VoiceMatch
{
    public string profileId { get; set; }
    public string name { get; set; }
    public double score { get; set; }
    public double margin { get; set; }
}

public class AiCorrection
{
    public string text { get; set; }
    public List<DiffSpan> diff { get; set; }
    public bool changed { get; set; }
}

public class DiffSpan
{
    public string op { get; set; }
    public string text { get; set; }
}

/// <summary>A frame pushed over the engine WebSocket.</summary>
public class WsMessage
{
    public string type { get; set; }
    public string kind { get; set; }
    public Caption caption { get; set; }
    public List<TranslationItem> items { get; set; }
    public string status { get; set; }
    public string captionId { get; set; }
    public VoiceMatch match { get; set; }
}

public class TranslationItem
{
    public string id { get; set; }
    public string lang { get; set; }
    public string text { get; set; }
    public AiCorrection ai { get; set; }
    public Dictionary<string, string> translations { get; set; }
}

/// <summary>Polling response from /captions.</summary>
public class CaptionResponse
{
    public string status { get; set; }
    public List<Caption> captions { get; set; }
    public int rev { get; set; }
    public List<Caption> updated { get; set; }
}

/// <summary>
/// Transparent, always-on-top caption overlay.
/// Shows three caption rows, each with an optional translation line.
/// Click-through by default; with --drag 1 the top grip becomes draggable
/// and the rest of the band stays click-through (WM_NCHITTEST).
/// </summary>
public class OverlayWindow : Window
{
    private const int GWL_EXSTYLE = -20;
    private const int WS_EX_TRANSPARENT = 0x00000020;
    private const int WS_EX_LAYERED = 0x00080000;
    private const int WS_EX_TOOLWINDOW = 0x00000080;
    private const int WS_EX_NOACTIVATE = 0x08000000;
    private const int WM_NCHITTEST = 0x0084;
    private const int HTTRANSPARENT = -1;
    private const int HTCAPTION = 2;

    /// <summary>Idle time after which a finished or stale band is cleared.</summary>
    private const double IdleClearSeconds = 8;
    /// <summary>Safety net for an engine that vanished mid-meeting without closing the socket.</summary>
    private const double RecordingIdleClearSeconds = 120;

    [DllImport("user32.dll", EntryPoint = "GetWindowLongPtr", SetLastError = true)]
    private static extern IntPtr GetWindowLongPtr(IntPtr hWnd, int index);
    [DllImport("user32.dll", EntryPoint = "SetWindowLongPtr", SetLastError = true)]
    private static extern IntPtr SetWindowLongPtr(IntPtr hWnd, int index, IntPtr value);

    private readonly int port;
    private readonly string token;
    private readonly double scale;
    private readonly bool drag;
    private readonly double gripHeight;
    private readonly int lines;
    private readonly TextBlock[] texts;
    private readonly TextBlock[] trans;
    private readonly DispatcherTimer timer = new DispatcherTimer();
    private readonly JavaScriptSerializer json = new JavaScriptSerializer();
    private static readonly HttpClient http = new HttpClient();
    private readonly ClientWebSocket socket = new ClientWebSocket();
    private readonly CancellationTokenSource closing = new CancellationTokenSource();
    private DateTime lastMessage = DateTime.UtcNow;
    private bool recording;
    private int lastSeq = 0;
    private int lastRev = 0;
    private readonly Caption[] shown;
    // WPF raises InvalidOperationException while arranging if one unfrozen
    // Freezable brush is shared by runs owned by different render contexts.
    // Frozen brushes have no dispatcher affinity and may be shared safely.
    private static Brush CreateFrozenBrush(byte red, byte green, byte blue)
    {
        var brush = new SolidColorBrush(Color.FromRgb(red, green, blue));
        brush.Freeze();
        return brush;
    }
    private static readonly Brush DeletedBrush = CreateFrozenBrush(0xF8, 0x71, 0x71);
    private static readonly Brush InsertedBrush = CreateFrozenBrush(0x86, 0xEF, 0xAC);
    private static readonly Brush SpeakerBrush = CreateFrozenBrush(0x9A, 0xD1, 0xFF);

    public OverlayWindow(int port, string token, double scale, bool drag, int lines)
    {
        this.lines = Math.Max(2, Math.Min(5, lines));
        this.port = port;
        this.token = token;
        this.scale = scale <= 0 ? 1.0 : scale;
        this.drag = drag;
        this.gripHeight = 34 * this.scale;
        this.texts = new TextBlock[this.lines];
        this.trans = new TextBlock[this.lines];
        this.shown = new Caption[this.lines];

        WindowStyle = WindowStyle.None;
        AllowsTransparency = true;
        Background = Brushes.Transparent;
        Topmost = true;
        ShowInTaskbar = false;
        ShowActivated = false;
        ResizeMode = ResizeMode.NoResize;
        SizeToContent = SizeToContent.Height;
        Width = 1180 * this.scale;

        var panel = new StackPanel();
        if (drag)
        {
            var grip = new Border();
            grip.Width = 42 * this.scale;
            grip.Height = 4 * this.scale;
            grip.CornerRadius = new CornerRadius(2 * this.scale);
            grip.Background = new SolidColorBrush(Color.FromArgb(0x66, 0xFF, 0xFF, 0xFF));
            grip.HorizontalAlignment = HorizontalAlignment.Center;
            grip.Margin = new Thickness(0, 0, 0, 6 * this.scale);
            panel.Children.Add(grip);
        }

        for (int i = 0; i < lines; i++)
        {
            double ratio = lines <= 1 ? 1.0 : (double)i / (lines - 1);
            texts[i] = new TextBlock();
            texts[i].FontFamily = new FontFamily("Microsoft YaHei UI, Yu Gothic UI, Segoe UI");
            texts[i].FontSize = (20 + ratio * 7) * this.scale;
            texts[i].Foreground = new SolidColorBrush(Color.FromArgb((byte)(255 * (0.55 + ratio * 0.45)), 0xFF, 0xFF, 0xFF));
            texts[i].TextWrapping = TextWrapping.Wrap;
            texts[i].Margin = new Thickness(0, 3 * this.scale, 0, 0);
            var shadow = new DropShadowEffect();
            shadow.BlurRadius = 8;
            shadow.ShadowDepth = 2;
            shadow.Direction = 315;
            shadow.Color = Colors.Black;
            shadow.Opacity = 0.9;
            texts[i].Effect = shadow;
            panel.Children.Add(texts[i]);

            trans[i] = new TextBlock();
            trans[i].FontFamily = new FontFamily("Microsoft YaHei UI, Yu Gothic UI, Segoe UI");
            trans[i].FontSize = (15 + ratio * 5) * this.scale;
            trans[i].Foreground = new SolidColorBrush(Color.FromArgb(0xE6, 0x9A, 0xD1, 0xFF));
            trans[i].TextWrapping = TextWrapping.Wrap;
            trans[i].Margin = new Thickness(0, 0, 0, 4 * this.scale);
            trans[i].Effect = shadow;
            panel.Children.Add(trans[i]);
        }

        var border = new Border();
        border.CornerRadius = new CornerRadius(18 * this.scale);
        border.Background = new SolidColorBrush(Color.FromArgb(0xD9, 0x0E, 0x10, 0x18));
        border.BorderBrush = new SolidColorBrush(Color.FromArgb(0x30, 0xFF, 0xFF, 0xFF));
        border.BorderThickness = new Thickness(1);
        border.Padding = new Thickness(28 * this.scale, 14 * this.scale, 28 * this.scale, 16 * this.scale);
        border.Child = panel;
        Content = border;

        var area = SystemParameters.WorkArea;
        Left = area.Left + (area.Width - Width) / 2;
        Top = area.Top + area.Height - 260 * this.scale;

        SourceInitialized += delegate
        {
            var helper = new WindowInteropHelper(this);
            IntPtr style = GetWindowLongPtr(helper.Handle, GWL_EXSTYLE);
            long value = style.ToInt64() | WS_EX_LAYERED | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE;
            if (!drag) value |= WS_EX_TRANSPARENT;
            SetWindowLongPtr(helper.Handle, GWL_EXSTYLE, new IntPtr(value));
            if (drag)
            {
                var source = HwndSource.FromHwnd(helper.Handle);
                if (source != null) source.AddHook(HitTest);
            }
        };

        timer.Interval = TimeSpan.FromSeconds(1);
        timer.Tick += delegate { IdleTick(); };
        Loaded += delegate
        {
            timer.Start();
            Task.Run(() => ListenAsync());
        };
        Closed += delegate
        {
            timer.Stop();
            try { closing.Cancel(); } catch {}
        };
    }

    /// <summary>Only the top grip accepts the mouse; everything else stays click-through.</summary>
    private IntPtr HitTest(IntPtr hwnd, int msg, IntPtr wParam, IntPtr lParam, ref bool handled)
    {
        if (msg != WM_NCHITTEST) return IntPtr.Zero;
        long value = lParam.ToInt64();
        int x = unchecked((short)(value & 0xFFFF));
        int y = unchecked((short)((value >> 16) & 0xFFFF));
        Point point = PointFromScreen(new Point(x, y));
        handled = true;
        if (point.Y >= 0 && point.Y <= gripHeight) return new IntPtr(HTCAPTION);
        return new IntPtr(HTTRANSPARENT);
    }

    /// <summary>Clear a finished or stale band; a live meeting must survive ordinary pauses.</summary>
    private void IdleTick()
    {
        Topmost = false;
        Topmost = true;
        double idle = (DateTime.UtcNow - lastMessage).TotalSeconds;
        if (idle < (recording ? RecordingIdleClearSeconds : IdleClearSeconds)) return;
        ClearRows();
    }

    private void ClearRows()
    {
        for (int i = 0; i < lines; i++) shown[i] = null;
        RenderShown();
    }

    /// <summary>Raw plus AI revision as coloured runs; a plain caption stays plain text.</summary>
    private void SetCaptionText(TextBlock block, Caption caption)
    {
        block.Inlines.Clear();
        if (caption == null) return;
        string speaker = caption.voiceMatch == null ? "" : (caption.voiceMatch.name ?? "").Trim();
        if (!string.IsNullOrEmpty(speaker))
        {
            var tag = new Run("[" + speaker.Replace("\r", " ").Replace("\n", " ") + "] ")
            {
                Foreground = SpeakerBrush,
                FontWeight = FontWeights.SemiBold,
                FontSize = block.FontSize * 0.78
            };
            block.Inlines.Add(tag);
        }
        bool hasAiText = false;
        var ai = caption.ai;
        if (ai != null && ai.diff != null && ai.diff.Count > 0)
        {
            foreach (var span in ai.diff)
            {
                if (span == null || string.IsNullOrEmpty(span.text)) continue;
                var run = new Run(span.text);
                if (span.op == "del")
                {
                    run.Foreground = DeletedBrush;
                    run.TextDecorations = TextDecorations.Strikethrough;
                }
                else if (span.op == "ins")
                {
                    run.Foreground = InsertedBrush;
                    run.FontWeight = FontWeights.SemiBold;
                }
                block.Inlines.Add(run);
                hasAiText = true;
            }
            if (hasAiText) return;
        }
        block.Inlines.Add(new Run(caption.text ?? ""));
    }

    private void RenderShown()
    {
        for (int i = 0; i < lines; i++)
        {
            SetCaptionText(texts[i], shown[i]);
            trans[i].Text = shown[i] == null ? "" : FormatTranslations(shown[i]);
        }
    }

    private async Task ListenAsync()
    {
        while (!closing.IsCancellationRequested)
        {
            using (var ws = new ClientWebSocket())
            {
                try
                {
                    string url = "ws://127.0.0.1:" + port + "/ingest";
                    if (token.Length > 0) url += "?token=" + Uri.EscapeDataString(token);
                    await ws.ConnectAsync(new Uri(url), closing.Token).ConfigureAwait(false);
                    await SyncSnapshot().ConfigureAwait(false);
                    var buffer = new byte[64 * 1024];
                    var frame = new MemoryStream();
                    while (ws.State == WebSocketState.Open && !closing.IsCancellationRequested)
                    {
                        var result = await ws.ReceiveAsync(new ArraySegment<byte>(buffer), closing.Token).ConfigureAwait(false);
                        if (result.MessageType == WebSocketMessageType.Close) break;
                        frame.Write(buffer, 0, result.Count);
                        if (!result.EndOfMessage) continue;
                        string text = Encoding.UTF8.GetString(frame.ToArray());
                        frame.SetLength(0);
                        HandleMessage(text);
                    }
                }
                catch (Exception)
                {
                    // Engine down or restarting: retry below.
                }
            }
            if (closing.IsCancellationRequested) break;
            try { await Task.Delay(1500, closing.Token).ConfigureAwait(false); } catch { break; }
        }
    }

    private async Task SyncSnapshot()
    {
        try
        {
            string url = "http://127.0.0.1:" + port + "/captions?since=" + lastSeq + "&rev=" + lastRev;
            if (token.Length > 0) url += "&token=" + Uri.EscapeDataString(token);
            using (var request = new HttpRequestMessage(HttpMethod.Get, url))
            using (var cancel = new CancellationTokenSource(2000))
            using (var response = await http.SendAsync(request, cancel.Token).ConfigureAwait(false))
            {
                response.EnsureSuccessStatusCode();
                string body = await response.Content.ReadAsStringAsync().ConfigureAwait(false);
                var parsed = json.Deserialize<CaptionResponse>(body);
                if (parsed != null) Dispatcher.BeginInvoke(new Action(() => ApplyResponse(parsed)));
            }
        }
        catch (Exception)
        {
            // The WebSocket events will fill in once the engine answers.
        }
    }

    private void HandleMessage(string text)
    {
        WsMessage message;
        try { message = json.Deserialize<WsMessage>(text); } catch { return; }
        if (message == null || string.IsNullOrEmpty(message.type)) return;
        if (message.type == "caption" && message.caption != null)
        {
            var caption = message.caption;
            Dispatcher.BeginInvoke(new Action(() => ApplyCaption(caption)));
        }
        else if (message.type == "translations" && message.items != null)
        {
            var items = message.items;
            Dispatcher.BeginInvoke(new Action(() => ApplyTranslations(items)));
        }
        else if (message.type == "ai" && message.items != null)
        {
            var items = message.items;
            Dispatcher.BeginInvoke(new Action(() => ApplyAiUpdates(items)));
        }
        else if (message.type == "voiceprints" && message.kind == "match" && message.match != null && message.captionId != null)
        {
            string captionId = message.captionId;
            VoiceMatch match = message.match;
            Dispatcher.BeginInvoke(new Action(() => ApplyVoiceMatch(captionId, match)));
        }
        else if (message.type == "status")
        {
            string status = message.status;
            Dispatcher.BeginInvoke(new Action(() => ApplyStatus(status)));
        }
    }

    /// <summary>Update a visible caption when its asynchronous voiceprint match arrives.</summary>
    private void ApplyVoiceMatch(string captionId, VoiceMatch match)
    {
        lastMessage = DateTime.UtcNow;
        bool changed = false;
        for (int i = 0; i < lines; i++)
        {
            if (shown[i] == null || shown[i].id != captionId) continue;
            shown[i].voiceMatch = match;
            changed = true;
        }
        if (changed) RenderShown();
    }

    /// <summary>Track whether a meeting is recording so pauses do not wipe the band.</summary>
    private void ApplyStatus(string status)
    {
        lastMessage = DateTime.UtcNow;
        bool wasRecording = recording;
        recording = status == "recording";
        // Leaving a meeting clears the band at once; the engine also closes this overlay.
        if (wasRecording && !recording) ClearRows();
    }

    private void ApplyCaption(Caption caption)
    {
        lastMessage = DateTime.UtcNow;
        // Captions only exist while a meeting records; this also covers a missed status frame.
        recording = true;
        if (caption.seq > lastSeq)
        {
            lastSeq = caption.seq;
            for (int i = 0; i < lines - 1; i++)
            {
                shown[i] = shown[i + 1];
            }
            shown[lines - 1] = caption;
            RenderShown();
        }
        else if (caption.seq == lastSeq)
        {
            shown[lines - 1] = caption;
            RenderShown();
        }
    }

    private void ApplyTranslations(List<TranslationItem> items)
    {
        lastMessage = DateTime.UtcNow;
        foreach (var item in items)
        {
            for (int i = 0; i < lines; i++)
            {
                if (shown[i] == null || shown[i].id != item.id) continue;
                if (shown[i].translations == null) shown[i].translations = new Dictionary<string, string>();
                shown[i].translations[item.lang] = item.text;
                trans[i].Text = FormatTranslations(shown[i]);
            }
        }
    }

    private void ApplyAiUpdates(List<TranslationItem> items)
    {
        lastMessage = DateTime.UtcNow;
        bool changed = false;
        foreach (var item in items)
        {
            for (int i = 0; i < lines; i++)
            {
                if (shown[i] == null || shown[i].id != item.id) continue;
                if (item.ai != null) shown[i].ai = item.ai;
                if (item.translations != null) shown[i].translations = item.translations;
                changed = true;
            }
        }
        if (changed) RenderShown();
    }

    private void ApplyResponse(CaptionResponse response)
    {
        if (response == null || response.captions == null) return;
        lastMessage = DateTime.UtcNow;
        recording = response.status == "recording";
        if (!recording)
        {
            // An idle engine has nothing live to show; never replay a finished meeting.
            ClearRows();
            if (response.rev > lastRev) lastRev = response.rev;
            return;
        }
        foreach (var caption in response.captions)
        {
            ApplyCaption(caption);
            if (caption.voiceMatch != null) ApplyVoiceMatch(caption.id, caption.voiceMatch);
        }
        if (response.updated != null)
        {
            foreach (var update in response.updated)
            {
                for (int i = 0; i < lines; i++)
                {
                    if (shown[i] != null && shown[i].id == update.id)
                    {
                        if (update.ai != null) shown[i].ai = update.ai;
                        shown[i].translations = update.translations;
                    }
                }
            }
            RenderShown();
        }
        if (response.rev > lastRev) lastRev = response.rev;
    }

    /// <summary>One line per target language, tagged so readers know which is which.</summary>
    private static string FormatTranslations(Caption caption)
    {
        var map = caption.translations;
        if (map == null || map.Count == 0) return caption.translation ?? "";
        string[] order = { "zh", "ja", "en" };
        var tags = new Dictionary<string, string> { { "zh", "中" }, { "ja", "日" }, { "en", "EN" } };
        var parts = new List<string>();
        foreach (var lang in order)
        {
            string value;
            if (map.TryGetValue(lang, out value) && !string.IsNullOrEmpty(value))
            {
                string tag;
                parts.Add((tags.TryGetValue(lang, out tag) ? tag : lang) + "｜" + value);
            }
        }
        foreach (var pair in map)
        {
            bool known = false;
            foreach (var lang in order) if (lang == pair.Key) known = true;
            if (!known && !string.IsNullOrEmpty(pair.Value)) parts.Add(pair.Key + "｜" + pair.Value);
        }
        return string.Join("\n", parts);
    }

    [STAThread]
    public static void Main(string[] args)
    {
        int port = 41871;
        string token = "";
        double scale = 1.0;
        bool drag = false;
        int lines = 3;
        for (int i = 0; i < args.Length; i++)
        {
            if (args[i] == "--port" && i + 1 < args.Length) port = int.Parse(args[++i]);
            else if (args[i] == "--token" && i + 1 < args.Length) token = args[++i];
            else if (args[i] == "--scale" && i + 1 < args.Length) scale = double.Parse(args[++i], CultureInfo.InvariantCulture);
            else if (args[i] == "--drag" && i + 1 < args.Length) drag = args[++i] == "1";
            else if (args[i] == "--lines" && i + 1 < args.Length) lines = int.Parse(args[++i]);
        }
        var app = new Application();
        app.ShutdownMode = ShutdownMode.OnMainWindowClose;
        app.Run(new OverlayWindow(port, token, scale, drag, lines));
    }
}
