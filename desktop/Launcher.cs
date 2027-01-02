using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

namespace PieAudioMastering
{
    internal static class Program
    {
        private const string AppTitle = "PieAudioMastering";
        private const string ResourceName = "PieAudioMastering.dist.zip";
        private const string IconResourceName = "PieAudioMastering.app.ico";
        private const string MutexName = "Local\\PieAudioMastering_DesktopApp_SingleInstance";

        [DllImport("user32.dll")]
        private static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

        [DllImport("user32.dll")]
        private static extern bool IsWindowVisible(IntPtr hWnd);

        [DllImport("user32.dll")]
        private static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

        [DllImport("user32.dll")]
        private static extern bool SetForegroundWindow(IntPtr hWnd);

        private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
        private const int SW_RESTORE = 9;

        [STAThread]
        private static int Main(string[] args)
        {
            bool createdNew;
            using (var mutex = new Mutex(true, MutexName, out createdNew))
            {
                if (!createdNew)
                {
                    FocusExistingWindow();
                    return 0;
                }

                Dictionary<string, byte[]> assets;
                try
                {
                    assets = LoadEmbeddedAssets();
                }
                catch (Exception ex)
                {
                    MessageBox.Show(
                        "Failed to load embedded app assets:\n" + ex.Message,
                        AppTitle,
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Error
                    );
                    return 1;
                }

                using (var server = new EmbeddedHttpServer(assets))
                {
                    try
                    {
                        server.Start();
                    }
                    catch (Exception ex)
                    {
                        MessageBox.Show(
                            "Failed to start local audio mastering server:\n" + ex.Message,
                            AppTitle,
                            MessageBoxButtons.OK,
                            MessageBoxIcon.Error
                        );
                        return 1;
                    }

                    string url = "http://127.0.0.1:" + server.Port + "/";

                    if (args != null && args.Length > 0 && string.Equals(args[0], "--smoke-test", StringComparison.OrdinalIgnoreCase))
                    {
                        return RunSmokeTest(server, url);
                    }

                    string browserPath = FindChromiumBrowser();
                    if (!string.IsNullOrEmpty(browserPath))
                    {
                        LaunchAppWindow(browserPath, url);
                    }
                    else
                    {
                        try
                        {
                            Process.Start(new ProcessStartInfo { FileName = url, UseShellExecute = true });
                        }
                        catch (Exception ex)
                        {
                            MessageBox.Show(
                                "Could not launch a web browser:\n" + ex.Message,
                                AppTitle,
                                MessageBoxButtons.OK,
                                MessageBoxIcon.Error
                            );
                            return 1;
                        }
                    }

                    // Keep the local server alive for the exact lifetime of the browser page.
                    // Edge/Chrome frequently hand off --app launches to a child/existing browser process
                    // and exit the initial stub process immediately, so we track the page's SSE stream
                    // instead of relying on Process.WaitForExit().
                    WaitForPageLifecycle(server);
                }
            }

            return 0;
        }

        private static void WaitForPageLifecycle(EmbeddedHttpServer server)
        {
            const int startupTimeoutMs = 30000;
            const int reloadGraceMs = 3000;

            var sw = Stopwatch.StartNew();
            DateTime? zeroClientsSince = null;

            while (true)
            {
                Thread.Sleep(250);

                int clients = server.ActiveKeepAliveClients;
                if (clients > 0)
                {
                    zeroClientsSince = null;
                    continue;
                }

                if (!server.HasHadKeepAliveClient)
                {
                    // Still waiting for browser window to open and connect
                    if (sw.ElapsedMilliseconds >= startupTimeoutMs)
                    {
                        // If requests are still arriving (e.g. slow page load), keep waiting
                        if ((DateTime.UtcNow - server.LastRequestUtc).TotalSeconds < 10)
                        {
                            continue;
                        }
                        break;
                    }
                    continue;
                }

                // Page was connected and now disconnected — allow brief grace for F5/Ctrl+R reload
                if (!zeroClientsSince.HasValue)
                {
                    zeroClientsSince = DateTime.UtcNow;
                }
                else if ((DateTime.UtcNow - zeroClientsSince.Value).TotalMilliseconds >= reloadGraceMs)
                {
                    break;
                }
            }
        }

        private static int RunSmokeTest(EmbeddedHttpServer server, string url)
        {
            try
            {
                using (var client = new WebClient())
                {
                    string html = client.DownloadString(url);
                    if (string.IsNullOrEmpty(html) ||
                        html.IndexOf("PieAudioMastering", StringComparison.OrdinalIgnoreCase) < 0 ||
                        html.IndexOf("/__pie_alive", StringComparison.OrdinalIgnoreCase) < 0)
                    {
                        return 2;
                    }

                    byte[] ico = client.DownloadData(url + "favicon.ico");
                    if (ico == null || ico.Length < 64)
                    {
                        return 3;
                    }
                }

                // Verify SSE keep-alive client tracking connects and disconnects cleanly
                var req = (HttpWebRequest)WebRequest.Create(url + "__pie_alive");
                req.Timeout = 5000;
                req.ReadWriteTimeout = 5000;
                using (var resp = (HttpWebResponse)req.GetResponse())
                using (var stream = resp.GetResponseStream())
                {
                    var buf = new byte[64];
                    int read = stream.Read(buf, 0, buf.Length);
                    if (read <= 0 || server.ActiveKeepAliveClients < 1)
                    {
                        return 4;
                    }
                }

                // Wait up to 2s for server to detect clean disconnect
                var sw = Stopwatch.StartNew();
                while (server.ActiveKeepAliveClients > 0 && sw.ElapsedMilliseconds < 2000)
                {
                    Thread.Sleep(50);
                }
                if (server.ActiveKeepAliveClients != 0)
                {
                    return 5;
                }

                return 0;
            }
            catch
            {
                return 6;
            }
        }

        private static void FocusExistingWindow()
        {
            try
            {
                EnumWindows((hWnd, lParam) =>
                {
                    if (!IsWindowVisible(hWnd)) return true;
                    var sb = new StringBuilder(256);
                    if (GetWindowText(hWnd, sb, sb.Capacity) > 0)
                    {
                        if (sb.ToString().IndexOf(AppTitle, StringComparison.OrdinalIgnoreCase) >= 0)
                        {
                            ShowWindow(hWnd, SW_RESTORE);
                            SetForegroundWindow(hWnd);
                            return false;
                        }
                    }
                    return true;
                }, IntPtr.Zero);
            }
            catch
            {
                // Ignore window focus errors
            }
        }

        private static Dictionary<string, byte[]> LoadEmbeddedAssets()
        {
            var assets = new Dictionary<string, byte[]>(StringComparer.OrdinalIgnoreCase);
            var asm = Assembly.GetExecutingAssembly();

            using (Stream stream = asm.GetManifestResourceStream(ResourceName))
            {
                if (stream == null)
                {
                    throw new InvalidOperationException("Embedded resource '" + ResourceName + "' not found.");
                }

                using (var archive = new ZipArchive(stream, ZipArchiveMode.Read))
                {
                    foreach (var entry in archive.Entries)
                    {
                        if (string.IsNullOrEmpty(entry.Name)) continue;

                        string key = "/" + entry.FullName.Replace('\\', '/').TrimStart('/');
                        using (var entryStream = entry.Open())
                        using (var ms = new MemoryStream())
                        {
                            entryStream.CopyTo(ms);
                            assets[key] = ms.ToArray();
                        }
                    }
                }
            }

            if (!assets.ContainsKey("/index.html"))
            {
                throw new InvalidOperationException("Embedded bundle is missing index.html.");
            }

            // Inject desktop keep-alive EventSource script into index.html (desktop build only)
            string html = Encoding.UTF8.GetString(assets["/index.html"]);
            const string keepAliveScript = "<script>(function(){var e=new EventSource('/__pie_alive');window.addEventListener('pagehide',function(){try{e.close();}catch(_){}});})();</script>";
            int bodyIdx = html.LastIndexOf("</body>", StringComparison.OrdinalIgnoreCase);
            if (bodyIdx >= 0)
            {
                html = html.Insert(bodyIdx, keepAliveScript);
            }
            else
            {
                html += keepAliveScript;
            }
            assets["/index.html"] = Encoding.UTF8.GetBytes(html);

            if (!assets.ContainsKey("/favicon.ico"))
            {
                using (Stream iconStream = asm.GetManifestResourceStream(IconResourceName))
                {
                    if (iconStream != null)
                    {
                        using (var ms = new MemoryStream())
                        {
                            iconStream.CopyTo(ms);
                            assets["/favicon.ico"] = ms.ToArray();
                        }
                    }
                }
            }

            return assets;
        }

        private static string FindChromiumBrowser()
        {
            string[] registryNames = { "msedge.exe", "chrome.exe", "brave.exe" };
            foreach (string exe in registryNames)
            {
                string path = LookupAppPathRegistry(exe);
                if (!string.IsNullOrEmpty(path) && File.Exists(path))
                {
                    return path;
                }
            }

            string pf86 = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86);
            string pf = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
            string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);

            string[] candidates =
            {
                Path.Combine(pf86, @"Microsoft\Edge\Application\msedge.exe"),
                Path.Combine(pf, @"Microsoft\Edge\Application\msedge.exe"),
                Path.Combine(local, @"Microsoft\Edge\Application\msedge.exe"),
                Path.Combine(pf, @"Google\Chrome\Application\chrome.exe"),
                Path.Combine(pf86, @"Google\Chrome\Application\chrome.exe"),
                Path.Combine(local, @"Google\Chrome\Application\chrome.exe"),
                Path.Combine(pf, @"BraveSoftware\Brave-Browser\Application\brave.exe"),
                Path.Combine(pf86, @"BraveSoftware\Brave-Browser\Application\brave.exe"),
                Path.Combine(local, @"BraveSoftware\Brave-Browser\Application\brave.exe")
            };

            foreach (string path in candidates)
            {
                if (!string.IsNullOrEmpty(path) && File.Exists(path))
                {
                    return path;
                }
            }

            return null;
        }

        private static string LookupAppPathRegistry(string exeName)
        {
            string subKey = @"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\" + exeName;
            foreach (var root in new[] { Registry.LocalMachine, Registry.CurrentUser })
            {
                try
                {
                    using (var key = root.OpenSubKey(subKey))
                    {
                        if (key != null)
                        {
                            var val = key.GetValue(null) as string;
                            if (!string.IsNullOrEmpty(val))
                            {
                                return val.Trim('"');
                            }
                        }
                    }
                }
                catch
                {
                    // Ignore registry permission errors
                }
            }
            return null;
        }

        private static void LaunchAppWindow(string browserPath, string url)
        {
            string appDataRoot = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                AppTitle
            );
            string profileDir = Path.Combine(appDataRoot, "AppProfile");
            Directory.CreateDirectory(profileDir);

            // Prevent Edge/Chrome First Run from auto-importing desktop browser profiles/extensions
            string firstRunFile = Path.Combine(profileDir, "First Run");
            if (!File.Exists(firstRunFile))
            {
                try { File.WriteAllText(firstRunFile, string.Empty); } catch { }
            }

            // Clean up legacy WebProfile directory from earlier test builds if present
            string legacyProfileDir = Path.Combine(appDataRoot, "WebProfile");
            if (Directory.Exists(legacyProfileDir))
            {
                try { Directory.Delete(legacyProfileDir, true); } catch { }
            }

            string browserArgs = string.Format(
                "--app=\"{0}\" --user-data-dir=\"{1}\" --window-size=1280,860 --disable-extensions --disable-sync --no-first-run --no-default-browser-check --disable-background-mode --disable-features=msEdgeSidebarV2,msImplicitSignIn",
                url,
                profileDir
            );

            var psi = new ProcessStartInfo
            {
                FileName = browserPath,
                Arguments = browserArgs,
                UseShellExecute = false
            };

            Process.Start(psi);
        }
    }

    internal sealed class EmbeddedHttpServer : IDisposable
    {
        private readonly Dictionary<string, byte[]> _assets;
        private readonly TcpListener _listener;
        private Thread _acceptThread;
        private volatile bool _running;
        private int _activeKeepAliveClients;
        private volatile bool _hasHadKeepAliveClient;
        private long _lastRequestTicks = DateTime.UtcNow.Ticks;

        public int Port { get; private set; }
        public int ActiveKeepAliveClients { get { return Volatile.Read(ref _activeKeepAliveClients); } }
        public bool HasHadKeepAliveClient { get { return _hasHadKeepAliveClient; } }
        public DateTime LastRequestUtc { get { return new DateTime(Interlocked.Read(ref _lastRequestTicks), DateTimeKind.Utc); } }

        public EmbeddedHttpServer(Dictionary<string, byte[]> assets)
        {
            _assets = assets;
            _listener = new TcpListener(IPAddress.Loopback, 0);
        }

        public void Start()
        {
            _listener.Start();
            Port = ((IPEndPoint)_listener.LocalEndpoint).Port;
            _running = true;
            _acceptThread = new Thread(AcceptLoop) { IsBackground = true, Name = "HttpAcceptLoop" };
            _acceptThread.Start();
        }

        private void AcceptLoop()
        {
            while (_running)
            {
                try
                {
                    TcpClient client = _listener.AcceptTcpClient();
                    ThreadPool.QueueUserWorkItem(HandleClient, client);
                }
                catch (SocketException)
                {
                    if (!_running) break;
                }
                catch (ObjectDisposedException)
                {
                    break;
                }
            }
        }

        private void HandleClient(object state)
        {
            using (var client = (TcpClient)state)
            {
                client.ReceiveTimeout = 5000;
                client.SendTimeout = 10000;

                try
                {
                    using (NetworkStream stream = client.GetStream())
                    {
                        string requestLine = ReadRequestLine(stream);
                        if (string.IsNullOrEmpty(requestLine)) return;

                        Interlocked.Exchange(ref _lastRequestTicks, DateTime.UtcNow.Ticks);

                        string[] parts = requestLine.Split(' ');
                        if (parts.Length < 2) return;

                        string method = parts[0].ToUpperInvariant();
                        string rawTarget = parts[1];

                        if (method != "GET" && method != "HEAD")
                        {
                            WriteResponse(stream, "405 Method Not Allowed", "text/plain; charset=utf-8", Encoding.UTF8.GetBytes("Method Not Allowed"), method == "HEAD");
                            return;
                        }

                        int queryIdx = rawTarget.IndexOf('?');
                        string path = queryIdx >= 0 ? rawTarget.Substring(0, queryIdx) : rawTarget;
                        path = Uri.UnescapeDataString(path);

                        if (string.Equals(path, "/__pie_alive", StringComparison.OrdinalIgnoreCase))
                        {
                            HandleKeepAliveStream(client, stream);
                            return;
                        }

                        if (string.IsNullOrEmpty(path) || path == "/")
                        {
                            path = "/index.html";
                        }

                        if (path.IndexOf("..", StringComparison.Ordinal) >= 0)
                        {
                            WriteResponse(stream, "400 Bad Request", "text/plain; charset=utf-8", Encoding.UTF8.GetBytes("Bad Request"), method == "HEAD");
                            return;
                        }

                        byte[] body;
                        if (!_assets.TryGetValue(path, out body))
                        {
                            WriteResponse(stream, "404 Not Found", "text/plain; charset=utf-8", Encoding.UTF8.GetBytes("Not Found"), method == "HEAD");
                            return;
                        }

                        string mime = GetContentType(path);
                        WriteResponse(stream, "200 OK", mime, body, method == "HEAD");
                    }
                }
                catch
                {
                    // Ignore aborted client connections
                }
            }
        }

        private void HandleKeepAliveStream(TcpClient client, NetworkStream stream)
        {
            _hasHadKeepAliveClient = true;
            Interlocked.Increment(ref _activeKeepAliveClients);
            try
            {
                client.ReceiveTimeout = 0;
                client.SendTimeout = 5000;

                byte[] headerBytes = Encoding.ASCII.GetBytes(
                    "HTTP/1.1 200 OK\r\n" +
                    "Content-Type: text/event-stream\r\n" +
                    "Cache-Control: no-cache\r\n" +
                    "Connection: keep-alive\r\n\r\n" +
                    ": ok\n\n"
                );
                stream.Write(headerBytes, 0, headerBytes.Length);
                stream.Flush();

                byte[] pingBytes = Encoding.ASCII.GetBytes(":\n\n");
                Socket sock = client.Client;
                int ticks = 0;

                while (_running)
                {
                    // Detect clean client FIN immediately (250ms poll)
                    if (sock.Poll(250000, SelectMode.SelectRead) && sock.Available == 0)
                    {
                        break;
                    }

                    ticks++;
                    if (ticks >= 8) // ~2 seconds
                    {
                        ticks = 0;
                        stream.Write(pingBytes, 0, pingBytes.Length);
                        stream.Flush();
                    }
                }
            }
            catch
            {
                // Client disconnected
            }
            finally
            {
                Interlocked.Decrement(ref _activeKeepAliveClients);
            }
        }

        private static string ReadRequestLine(NetworkStream stream)
        {
            using (var reader = new StreamReader(stream, Encoding.ASCII, false, 4096, true))
            {
                string firstLine = reader.ReadLine();
                if (string.IsNullOrEmpty(firstLine)) return null;

                string line;
                int headerLines = 0;
                while (!string.IsNullOrEmpty(line = reader.ReadLine()) && headerLines < 128)
                {
                    headerLines++;
                }

                return firstLine;
            }
        }

        private static void WriteResponse(NetworkStream stream, string status, string contentType, byte[] body, bool headOnly)
        {
            var headers = new StringBuilder();
            headers.Append("HTTP/1.1 ").Append(status).Append("\r\n");
            headers.Append("Content-Type: ").Append(contentType).Append("\r\n");
            headers.Append("Content-Length: ").Append(body.Length).Append("\r\n");
            headers.Append("Cache-Control: no-cache\r\n");
            headers.Append("Cross-Origin-Opener-Policy: same-origin\r\n");
            headers.Append("Cross-Origin-Embedder-Policy: require-corp\r\n");
            headers.Append("Connection: close\r\n\r\n");

            byte[] headerBytes = Encoding.ASCII.GetBytes(headers.ToString());
            stream.Write(headerBytes, 0, headerBytes.Length);
            if (!headOnly && body.Length > 0)
            {
                stream.Write(body, 0, body.Length);
            }
            stream.Flush();
        }

        private static string GetContentType(string path)
        {
            string ext = Path.GetExtension(path).ToLowerInvariant();
            switch (ext)
            {
                case ".html": return "text/html; charset=utf-8";
                case ".js":
                case ".mjs": return "application/javascript; charset=utf-8";
                case ".css": return "text/css; charset=utf-8";
                case ".svg": return "image/svg+xml";
                case ".png": return "image/png";
                case ".jpg":
                case ".jpeg": return "image/jpeg";
                case ".ico": return "image/x-icon";
                case ".json": return "application/json; charset=utf-8";
                case ".wasm": return "application/wasm";
                case ".woff2": return "font/woff2";
                case ".woff": return "font/woff";
                case ".wav": return "audio/wav";
                default: return "application/octet-stream";
            }
        }

        public void Dispose()
        {
            _running = false;
            try { _listener.Stop(); } catch { }
        }
    }
}
