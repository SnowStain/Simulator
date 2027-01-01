using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Security.Cryptography;
using System.Threading;
using System.Windows.Forms;

[assembly: AssemblyTitle("ARTINX-Soul")]
[assembly: AssemblyProduct("ARTINX-Soul")]
[assembly: AssemblyDescription("ARTINX-Soul 桌面版")]
[assembly: AssemblyVersion("1.4.0.0")]

static class Launcher {
    static readonly string Root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                                                "ARTINX-Soul Online", "Versions");
    static readonly string Release = Payload.Hash.Substring(0, 24);
    static readonly string Destination = Path.Combine(Root, Release);
    static readonly string Game = Path.Combine(Destination, "ARTINX-Soul.exe");
    static bool Installed() {
        var mark = Path.Combine(Destination, "complete");
        return File.Exists(Game) && File.Exists(Path.Combine(Destination, "resources", "app", "main.cjs"))
            && File.Exists(mark) && File.ReadAllText(mark) == Payload.Hash;
    }

    static void Extract(Action<int> progress) {
        Directory.CreateDirectory(Root);
        string pending = Path.Combine(Root, Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(pending);
        using (var input = Assembly.GetExecutingAssembly().GetManifestResourceStream("Game.zip")) {
            using (var sha = SHA256.Create()) {
                string hash = BitConverter.ToString(sha.ComputeHash(input)).Replace("-", "").ToLowerInvariant();
                if (hash != Payload.Hash) throw new InvalidDataException("文件校验失败，请重新获取原始程序。");
            }
            input.Position = 0;
            using (var zip = new ZipArchive(input, ZipArchiveMode.Read)) {
                int count = 0;
                foreach (var entry in zip.Entries) {
                    string file = Path.GetFullPath(Path.Combine(pending, entry.FullName));
                    if (!file.StartsWith(pending + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
                        throw new InvalidDataException("无效的资源路径");
                    Directory.CreateDirectory(Path.GetDirectoryName(file));
                    using (Stream source = entry.Open())
                    using (FileStream output = new FileStream(file, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                        source.CopyTo(output);
                    if ((++count % 12) == 0) progress(count * 100 / zip.Entries.Count);
                }
            }
        }
        File.WriteAllText(Path.Combine(pending, "complete"), Payload.Hash);
        if (Directory.Exists(Destination))
            Directory.Move(Destination, Destination + ".backup-" + Guid.NewGuid().ToString("N"));
        Directory.Move(pending, Destination);
    }

    [STAThread]
    static void Main() {
        Application.EnableVisualStyles();
        try {
            using (var mutex = new Mutex(false, @"Local\ARTINX-Soul-" + Release)) {
                try { if (!mutex.WaitOne(TimeSpan.FromMinutes(3))) throw new TimeoutException("请等待首次启动完成。"); }
                catch (AbandonedMutexException) {}
                try {
                    if (!Installed()) {
                        using (var box = new Form()) {
                            box.Text = "ARTINX-Soul";
                            box.FormBorderStyle = FormBorderStyle.FixedDialog;
                            box.StartPosition = FormStartPosition.CenterScreen;
                            box.ClientSize = new Size(450, 122);
                            box.ControlBox = false;
                            box.BackColor = Color.FromArgb(23, 14, 43);
                            var label = new Label {Text="首次启动，正在准备本机游戏资源…", ForeColor=Color.White,
                                Font=new Font("Microsoft YaHei UI",12), AutoSize=true, Left=28, Top=27};
                            var bar = new ProgressBar {Left=30, Top=76, Width=390, Height=10};
                            box.Controls.Add(label);
                            box.Controls.Add(bar);
                            box.Show();
                            Application.DoEvents();
                            Extract(delegate (int n) {bar.Value = n; Application.DoEvents();});
                        }
                    }
                } finally {mutex.ReleaseMutex();}
            }
            var app = new ProcessStartInfo(Game) {UseShellExecute=false, WorkingDirectory=Destination};
            app.EnvironmentVariables.Remove("ELECTRON_RUN_AS_NODE");
            app.EnvironmentVariables["ARTINX_ONLINE_LAUNCHER"] = Application.ExecutablePath;
            Process.Start(app);
        } catch (Exception err) {
            MessageBox.Show("无法启动游戏，请检查磁盘空间和目录权限。\n" + err.Message,
                "ARTINX-Soul", MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
    }
}
