using System;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Security.Cryptography;
using System.Windows.Forms;

static class CloudEntry {
    static string Digest(string file) {
        using (var hash = SHA256.Create())
        using (var input = File.OpenRead(file))
            return BitConverter.ToString(hash.ComputeHash(input)).Replace("-", "");
    }
    static void Apply(string dir) {
        var entry = Path.Combine(dir, "package.json");
        var backup = Path.Combine(dir, "package.before-cloud.json");
        var online = Path.Combine(dir, "online");
        bool prior = Digest(entry) == "34824A3BC2F2016D2F142B5B4CF608719D36A62C6C6DD2996FD7BE90FE293883" &&
            Directory.Exists(online) && !File.Exists(Path.Combine(online,"update.cjs"));
        if ((!prior && Digest(entry) != "04B8A796D641028FDC20FE7E1A8D1212180E5C24BB2DD6709F1E4610C6A2A82C") ||
            Digest(Path.Combine(dir, "main.cjs")) != "B2986319DEC6543CED58F6861A0763204D17D62F31532CC43B81272999F835C9" ||
            (!prior && (File.Exists(backup) || Directory.Exists(online))))
            throw new IOException("入口已修改或已经更新，未覆盖任何文件。");
        var stage = Path.Combine(dir, "cloud-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(stage);
        using (var input = Assembly.GetExecutingAssembly().GetManifestResourceStream("Update.zip"))
        using (var archive = new ZipArchive(input, ZipArchiveMode.Read)) {
            foreach (var file in new [] {"online/decision.mjs","online/panel.cjs","online/main.cjs","online/preload.cjs","online/choose.cjs","online/update.cjs","online/public.pem","online/THIRD_PARTY_NOTICES.md","online/room.json","package.json"}) {
                if (prior && file == "package.json") continue;
                using (var src = archive.GetEntry(file).Open())
                using (var dest = new FileStream(Path.Combine(stage,Path.GetFileName(file)),FileMode.CreateNew))
                    src.CopyTo(dest);
            }
        }
        if (prior) {
            string previous = stage + ".previous";
            Directory.Move(online, previous);
            try { Directory.Move(stage, online); }
            catch { Directory.Move(previous,online); throw; }
            return;
        }
        Directory.Move(stage, online);
        try { File.Replace(Path.Combine(online,"package.json"),entry,backup); }
        catch { Directory.Move(online,stage); throw; }
    }

    [STAThread]
    static void Main() {
        try {
            string root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "ARTINX-Soul","Versions");
            using (var pick = new OpenFileDialog()) {
                pick.Title = "关闭游戏后，选择完整版解压目录中的 ARTINX-Soul.exe";
                pick.InitialDirectory = root;
                pick.Filter = "ARTINX-Soul|ARTINX-Soul.exe";
                if (pick.ShowDialog() != DialogResult.OK) return;
                var dir = Path.Combine(Path.GetDirectoryName(pick.FileName),"resources","app");
                if (MessageBox.Show("为此版本添加云房间入口并备份原入口？\n"+dir,"ARTINX-Soul",MessageBoxButtons.OKCancel) != DialogResult.OK) return;
                Apply(dir);
            }
            MessageBox.Show("更新完成。请从原来的图标启动游戏。","ARTINX-Soul");
        } catch (Exception err) { MessageBox.Show(err.Message,"ARTINX-Soul"); }
    }
}
