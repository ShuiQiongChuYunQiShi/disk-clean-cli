using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace DiskCleanUi;

public class MainForm : Form
{
    private readonly int _port;
    private readonly string _token;
    private WebView2 _web;

    public MainForm(int port, string token)
    {
        _port = port;
        _token = token;
        Text = "disk-clean — 磁盘清理与分析";
        StartPosition = FormStartPosition.CenterScreen;
        Size = new Size(1280, 820);
        MinimumSize = new Size(960, 640);

        _web = new WebView2
        {
            Dock = DockStyle.Fill,
            DefaultBackgroundColor = Color.FromArgb(18, 20, 26),
        };
        Controls.Add(_web);

        Load += async (_, _) => await InitializeWebViewAsync();

        // Closing the window must not silently kill a running clean/organize/hardlink task:
        // the engine keeps it alive and Program waits for it after the window closes.
        FormClosing += (_, e) =>
        {
            if (e.Cancel) return;
            var n = QueryMutating();
            if (n == 0) return;
            var msg = n < 0
                ? "无法确认后台是否仍有清理/整理/硬链接任务。\n关闭窗口后会继续等待可能存在的任务完成，不会在写入中途终止。\n确定关闭？"
                : "后台正在执行清理/整理/硬链接任务（" + n + " 个）。\n关闭窗口后会等待任务完成（不会在写入中途终止；超过 60 秒仍会继续等待并记录日志）。\n确定关闭？";
            var answer = MessageBox.Show(msg, "disk-clean", MessageBoxButtons.YesNo, MessageBoxIcon.Warning);
            if (answer != DialogResult.Yes) e.Cancel = true;
        };
    }

    // 询问引擎还有几个不可硬杀的 mutating 子任务。
    // D 整改：查询失败/HTTP 失败不能按 0（不阻塞关闭）处理——返回 -1（未知），
    // 调用方按“可能仍有任务”确认并等待，避免写入中途关闭导致映射/审计丢失。
    private int QueryMutating()
    {
        try
        {
            using var http = new HttpClient { Timeout = TimeSpan.FromSeconds(3) };
            using var req = new HttpRequestMessage(HttpMethod.Get, $"http://127.0.0.1:{_port}/api/tasks/active");
            req.Headers.Authorization = new System.Net.Http.Headers.AuthenticationHeaderValue("Bearer", _token);
            using var resp = http.Send(req);
            if (!resp.IsSuccessStatusCode) return -1;
            var text = new StreamReader(resp.Content.ReadAsStream()).ReadToEnd();
            using var doc = System.Text.Json.JsonDocument.Parse(text);
            return doc.RootElement.TryGetProperty("mutating", out var m) ? m.GetInt32() : -1;
        }
        catch { return -1; }
    }

    private async Task InitializeWebViewAsync()
    {
        try
        {
            Log("webview init start");
            var env = await CoreWebView2Environment.CreateAsync(
                userDataFolder: Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                    "disk-clean", "webview2"));
            Log("webview env ok");
            await _web.EnsureCoreWebView2Async(env);
            Log("core webview2 ok");

            // Inject the session token so the frontend can authenticate API calls.
            // Backend ignores tokens for /api/health; everything else requires Bearer.
            var script = $"window.__DSK_TOKEN__ = '{_token}';" +
                         $"window.__DSK_URL__ = 'http://127.0.0.1:{_port}';";
            await _web.CoreWebView2.AddScriptToExecuteOnDocumentCreatedAsync(script);
            _web.CoreWebView2.Navigate($"http://127.0.0.1:{_port}/");
            Log("navigate ok");
        }
        catch (Exception ex)
        {
            Log("WEBVIEW FAIL: " + ex);
            MessageBox.Show(
                "无法初始化 WebView2。\n\n" + ex.Message +
                "\n\n请确认已安装 Microsoft Edge WebView2 Runtime（安装器可代为安装）。",
                "disk-clean", MessageBoxButtons.OK, MessageBoxIcon.Error);
            Close();
        }
    }

    static void Log(string msg)
    {
        try
        {
            System.IO.File.AppendAllText(
                System.IO.Path.Combine(System.IO.Path.GetTempPath(), "disk-clean-ui.log"),
                DateTime.Now.ToString("HH:mm:ss.fff") + " " + msg + "\r\n");
        }
        catch { }
    }
}