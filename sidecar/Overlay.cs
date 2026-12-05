using System;
using System.Collections.Generic;
using System.Net;
using System.Runtime.InteropServices;
using System.Text;
using System.Web.Script.Serialization;
using System.Windows;
using System.Windows.Controls;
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
}

/// <summary>Polling response from /captions.</summary>
public class CaptionResponse
{
    public string status { get; set; }
    public List<Caption> captions { get; set; }
}

/// <summary>
/// Transparent, always-on-top, click-through caption overlay.
/// Shows three caption rows, each with an optional translation line.
/// </summary>
public class OverlayWindow : Window
{
    private const int GWL_EXSTYLE = -20;
    private const int WS_EX_TRANSPARENT = 0x00000020;
    private const int WS_EX_LAYERED = 0x00080000;
    private const int WS_EX_TOOLWINDOW = 0x00000080;
    private const int WS_EX_NOACTIVATE = 0x08000000;

    [DllImport("user32.dll", EntryPoint = "GetWindowLongPtr", SetLastError = true)]
    private static extern IntPtr GetWindowLongPtr(IntPtr hWnd, int index);
    [DllImport("user32.dll", EntryPoint = "SetWindowLongPtr", SetLastError = true)]
    private static extern IntPtr SetWindowLongPtr(IntPtr hWnd, int index, IntPtr value);

    private readonly int port;
    private readonly string token;
    private readonly TextBlock[] texts = new TextBlock[3];
    private readonly TextBlock[] trans = new TextBlock[3];
    private readonly DispatcherTimer timer = new DispatcherTimer();
    private readonly JavaScriptSerializer json = new JavaScriptSerializer();
    private int lastSeq = 0;
    private int emptyTicks = 0;

    public OverlayWindow(int port, string token)
    {
        this.port = port;
        this.token = token;

        WindowStyle = WindowStyle.None;
        AllowsTransparency = true;
        Background = Brushes.Transparent;
        Topmost = true;
        ShowInTaskbar = false;
        ShowActivated = false;
        ResizeMode = ResizeMode.NoResize;
        SizeToContent = SizeToContent.Height;
        Width = 1180;

        var panel = new StackPanel();
        double[] textSizes = { 20, 23, 27 };
        double[] textOpacity = { 0.55, 0.75, 1.0 };
        int[] transSizes = { 15, 17, 20 };

        for (int i = 0; i < 3; i++)
        {
            texts[i] = new TextBlock();
            texts[i].FontFamily = new FontFamily("Microsoft YaHei UI, Yu Gothic UI, Segoe UI");
            texts[i].FontSize = textSizes[i];
            texts[i].Foreground = new SolidColorBrush(Color.FromArgb((byte)(255 * textOpacity[i]), 0xFF, 0xFF, 0xFF));
            texts[i].TextWrapping = TextWrapping.Wrap;
            texts[i].Margin = new Thickness(0, 3, 0, 0);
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
            trans[i].FontSize = transSizes[i];
            trans[i].Foreground = new SolidColorBrush(Color.FromArgb(0xE6, 0x9A, 0xD1, 0xFF));
            trans[i].TextWrapping = TextWrapping.Wrap;
            trans[i].Margin = new Thickness(0, 0, 0, 4);
            trans[i].Effect = shadow;
            panel.Children.Add(trans[i]);
        }

        var border = new Border();
        border.CornerRadius = new CornerRadius(18);
        border.Background = new SolidColorBrush(Color.FromArgb(0xD9, 0x0E, 0x10, 0x18));
        border.BorderBrush = new SolidColorBrush(Color.FromArgb(0x30, 0xFF, 0xFF, 0xFF));
        border.BorderThickness = new Thickness(1);
        border.Padding = new Thickness(28, 14, 28, 16);
        border.Child = panel;
        Content = border;

        var area = SystemParameters.WorkArea;
        Left = area.Left + (area.Width - Width) / 2;
        Top = area.Top + area.Height - 260;

        SourceInitialized += delegate
        {
            var helper = new WindowInteropHelper(this);
            IntPtr style = GetWindowLongPtr(helper.Handle, GWL_EXSTYLE);
            long value = style.ToInt64() | WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE;
            SetWindowLongPtr(helper.Handle, GWL_EXSTYLE, new IntPtr(value));
        };

        timer.Interval = TimeSpan.FromMilliseconds(280);
        timer.Tick += delegate { Poll(); };
        Loaded += delegate { timer.Start(); };
        Closed += delegate { timer.Stop(); };
    }

    private void Poll()
    {
        // Keep the band above other topmost windows (PowerPoint, Zoom fullscreen).
        Topmost = false;
        Topmost = true;
        try
        {
            string url = "http://127.0.0.1:" + port + "/captions?since=" + lastSeq;
            if (token.Length > 0) url += "&token=" + Uri.EscapeDataString(token);
            var client = new WebClient();
            client.Encoding = Encoding.UTF8;
            string body = client.DownloadString(url);
            var response = json.Deserialize<CaptionResponse>(body);
            if (response == null || response.captions == null) return;
            foreach (var caption in response.captions)
            {
                if (caption.seq > lastSeq)
                {
                    lastSeq = caption.seq;
                    for (int i = 0; i < 2; i++)
                    {
                        texts[i].Text = texts[i + 1].Text;
                        trans[i].Text = trans[i + 1].Text;
                    }
                    texts[2].Text = caption.text;
                    trans[2].Text = FormatTranslations(caption);
                    emptyTicks = 0;
                }
                else if (caption.seq == lastSeq)
                {
                    string formatted = FormatTranslations(caption);
                    if (formatted.Length > 0 && formatted != trans[2].Text) trans[2].Text = formatted;
                }
            }
            if (response.status == "idle" && emptyTicks > 24)
            {
                for (int i = 0; i < 3; i++)
                {
                    texts[i].Text = "";
                    trans[i].Text = "";
                }
            }
            emptyTicks++;
        }
        catch (Exception)
        {
            // Engine not up yet, or restarting: keep the last captions.
        }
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
        for (int i = 0; i < args.Length; i++)
        {
            if (args[i] == "--port" && i + 1 < args.Length) port = int.Parse(args[++i]);
            else if (args[i] == "--token" && i + 1 < args.Length) token = args[++i];
        }
        var app = new Application();
        app.ShutdownMode = ShutdownMode.OnMainWindowClose;
        app.Run(new OverlayWindow(port, token));
    }
}
