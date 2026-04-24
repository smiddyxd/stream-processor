using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Text;
using System.Windows.Forms;

public class ProcessCallsWinGui : Form
{
    TextBox workspaceBox = new TextBox();
    TextBox jsonBox = new TextBox();
    TextBox videoBox = new TextBox();
    TextBox outputBox = new TextBox();
    TextBox pythonBox = new TextBox();
    TextBox fpsBox = new TextBox();
    TextBox ffmpegBox = new TextBox();
    TextBox autoEditorBox = new TextBox();
    TextBox autoExportBox = new TextBox();
    TextBox autoArgsBox = new TextBox();
    TextBox crfBox = new TextBox();
    TextBox presetBox = new TextBox();
    TextBox aacBox = new TextBox();
    TextBox mp3Box = new TextBox();
    ComboBox pathModeBox = new ComboBox();
    CheckBox skipExistingBox = new CheckBox();
    CheckBox skipAutoBox = new CheckBox();
    CheckBox dryRunBox = new CheckBox();
    RichTextBox logBox = new RichTextBox();
    Button runButton = new Button();
    Button stopButton = new Button();
    Process process;

    public ProcessCallsWinGui()
    {
        Text = "Livestream Call Processor";
        Width = 1040;
        Height = 760;
        MinimumSize = new Size(900, 640);

        string baseDir = AppDomain.CurrentDomain.BaseDirectory;
        workspaceBox.Text = baseDir;
        outputBox.Text = Path.Combine(baseDir, "processed_calls");
        pythonBox.Text = "python";
        fpsBox.Text = "60000/1001";
        ffmpegBox.Text = "ffmpeg";
        autoEditorBox.Text = "auto-editor";
        autoExportBox.Text = "final-cut-pro";
        crfBox.Text = "18";
        presetBox.Text = "veryfast";
        aacBox.Text = "192k";
        mp3Box.Text = "2";
        pathModeBox.Items.AddRange(new object[] { "auto", "normal", "short" });
        pathModeBox.SelectedIndex = 0;
        skipExistingBox.Text = "Skip existing generated files";
        skipExistingBox.Checked = true;
        skipAutoBox.Text = "Skip auto-editor";
        dryRunBox.Text = "Dry run";

        BuildUi();
    }

    void BuildUi()
    {
        var root = new TableLayoutPanel();
        root.Dock = DockStyle.Fill;
        root.ColumnCount = 1;
        root.RowCount = 5;
        root.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        root.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        root.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        root.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
        root.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        Controls.Add(root);

        var title = new Label();
        title.Text = "Livestream Call Processor";
        title.Font = new Font(Font.FontFamily, 16, FontStyle.Bold);
        title.AutoSize = true;
        title.Padding = new Padding(12, 12, 12, 0);
        root.Controls.Add(title, 0, 0);

        var inputs = Group("Inputs");
        inputs.ColumnCount = 3;
        inputs.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 120));
        inputs.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        inputs.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 90));
        AddPathRow(inputs, 0, "Working folder", workspaceBox, BrowseFolder);
        AddPathRow(inputs, 1, "Export JSON", jsonBox, BrowseJson);
        AddPathRow(inputs, 2, "Video file", videoBox, BrowseVideo);
        AddPathRow(inputs, 3, "Output folder", outputBox, BrowseOutput);
        root.Controls.Add(inputs, 0, 1);

        var opts = Group("Options");
        opts.ColumnCount = 4;
        opts.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 120));
        opts.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 50));
        opts.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 120));
        opts.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 50));
        AddEntry(opts, 0, 0, "Python", pythonBox);
        AddEntry(opts, 0, 2, "FPS", fpsBox);
        AddEntry(opts, 1, 0, "ffmpeg", ffmpegBox);
        AddEntry(opts, 1, 2, "auto-editor", autoEditorBox);
        AddEntry(opts, 2, 0, "auto export", autoExportBox);
        AddEntry(opts, 2, 2, "CRF", crfBox);
        AddEntry(opts, 3, 0, "x264 preset", presetBox);
        AddEntry(opts, 3, 2, "AAC bitrate", aacBox);
        AddEntry(opts, 4, 0, "MP3 quality", mp3Box);
        opts.Controls.Add(new Label { Text = "path URL mode", AutoSize = true, Anchor = AnchorStyles.Left }, 2, 4);
        opts.Controls.Add(pathModeBox, 3, 4);
        opts.Controls.Add(new Label { Text = "auto args", AutoSize = true, Anchor = AnchorStyles.Left }, 0, 5);
        opts.Controls.Add(autoArgsBox, 1, 5);
        opts.SetColumnSpan(autoArgsBox, 3);
        var checks = new FlowLayoutPanel { Dock = DockStyle.Fill, AutoSize = true };
        checks.Controls.Add(skipExistingBox);
        checks.Controls.Add(skipAutoBox);
        checks.Controls.Add(dryRunBox);
        opts.Controls.Add(checks, 0, 6);
        opts.SetColumnSpan(checks, 4);
        root.Controls.Add(opts, 0, 2);

        var logGroup = GroupBoxOnly("Run Log");
        logBox.Dock = DockStyle.Fill;
        logBox.ReadOnly = true;
        logBox.Font = new Font("Consolas", 9);
        logGroup.Controls.Add(logBox);
        root.Controls.Add(logGroup, 0, 3);

        var actions = new FlowLayoutPanel();
        actions.FlowDirection = FlowDirection.RightToLeft;
        actions.Dock = DockStyle.Fill;
        actions.Padding = new Padding(12);
        runButton.Text = "Process";
        runButton.Width = 110;
        runButton.Click += delegate { StartProcess(); };
        stopButton.Text = "Stop";
        stopButton.Width = 90;
        stopButton.Enabled = false;
        stopButton.Click += delegate { StopProcess(); };
        actions.Controls.Add(runButton);
        actions.Controls.Add(stopButton);
        root.Controls.Add(actions, 0, 4);
    }

    TableLayoutPanel Group(string text)
    {
        var box = GroupBoxOnly(text);
        var panel = new TableLayoutPanel();
        panel.Dock = DockStyle.Fill;
        panel.Padding = new Padding(8);
        panel.AutoSize = true;
        box.Controls.Add(panel);
        return panel;
    }

    GroupBox GroupBoxOnly(string text)
    {
        var box = new GroupBox();
        box.Text = text;
        box.Dock = DockStyle.Fill;
        box.Padding = new Padding(12);
        box.Margin = new Padding(12, 6, 12, 6);
        return box;
    }

    void AddPathRow(TableLayoutPanel panel, int row, string label, TextBox box, Action<TextBox> browse)
    {
        box.Dock = DockStyle.Fill;
        var button = new Button { Text = "Browse", Dock = DockStyle.Fill };
        button.Click += delegate { browse(box); };
        panel.Controls.Add(new Label { Text = label, AutoSize = true, Anchor = AnchorStyles.Left }, 0, row);
        panel.Controls.Add(box, 1, row);
        panel.Controls.Add(button, 2, row);
    }

    void AddEntry(TableLayoutPanel panel, int row, int col, string label, TextBox box)
    {
        box.Dock = DockStyle.Fill;
        panel.Controls.Add(new Label { Text = label, AutoSize = true, Anchor = AnchorStyles.Left }, col, row);
        panel.Controls.Add(box, col + 1, row);
    }

    string Workspace()
    {
        return String.IsNullOrWhiteSpace(workspaceBox.Text) ? AppDomain.CurrentDomain.BaseDirectory : workspaceBox.Text;
    }

    void BrowseFolder(TextBox box)
    {
        using (var dialog = new FolderBrowserDialog())
        {
            dialog.SelectedPath = Directory.Exists(box.Text) ? box.Text : Workspace();
            if (dialog.ShowDialog(this) == DialogResult.OK) box.Text = dialog.SelectedPath;
        }
    }

    void BrowseOutput(TextBox box) { BrowseFolder(box); }

    void BrowseJson(TextBox box)
    {
        using (var dialog = new OpenFileDialog())
        {
            dialog.InitialDirectory = Workspace();
            dialog.Filter = "JSON files (*.json)|*.json|All files (*.*)|*.*";
            if (dialog.ShowDialog(this) == DialogResult.OK) box.Text = dialog.FileName;
        }
    }

    void BrowseVideo(TextBox box)
    {
        using (var dialog = new OpenFileDialog())
        {
            dialog.InitialDirectory = Workspace();
            dialog.Filter = "Video files|*.mp4;*.mov;*.mkv;*.webm;*.m4v|All files (*.*)|*.*";
            if (dialog.ShowDialog(this) == DialogResult.OK) box.Text = dialog.FileName;
        }
    }

    string Quote(string value)
    {
        if (value == null) value = "";
        return "\"" + value.Replace("\"", "\\\"") + "\"";
    }

    string BuildArguments()
    {
        var args = new StringBuilder();
        args.Append(Quote(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "process_calls.py")));
        args.Append(" ").Append(Quote(jsonBox.Text));
        args.Append(" ").Append(Quote(videoBox.Text));
        args.Append(" --out-dir ").Append(Quote(outputBox.Text));
        args.Append(" --fps ").Append(Quote(fpsBox.Text));
        args.Append(" --ffmpeg-bin ").Append(Quote(ffmpegBox.Text));
        args.Append(" --auto-editor-bin ").Append(Quote(autoEditorBox.Text));
        args.Append(" --auto-editor-export ").Append(Quote(autoExportBox.Text));
        args.Append(" --auto-editor-args ").Append(Quote(autoArgsBox.Text));
        args.Append(" --crf ").Append(Quote(crfBox.Text));
        args.Append(" --x264-preset ").Append(Quote(presetBox.Text));
        args.Append(" --aac-bitrate ").Append(Quote(aacBox.Text));
        args.Append(" --mp3-quality ").Append(Quote(mp3Box.Text));
        args.Append(" --path-url-mode ").Append(Quote(pathModeBox.Text));
        if (skipExistingBox.Checked) args.Append(" --skip-existing");
        if (skipAutoBox.Checked) args.Append(" --skip-auto-editor");
        if (dryRunBox.Checked) args.Append(" --dry-run");
        return args.ToString();
    }

    bool ValidateInputs()
    {
        if (!File.Exists(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "process_calls.py")))
        {
            MessageBox.Show(this, "process_calls.py must be next to this executable.", "Missing script", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return false;
        }
        if (!File.Exists(jsonBox.Text))
        {
            MessageBox.Show(this, "Choose an exported JSON file.", "Missing JSON", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return false;
        }
        if (!File.Exists(videoBox.Text))
        {
            MessageBox.Show(this, "Choose a livestream video file.", "Missing video", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return false;
        }
        return true;
    }

    void StartProcess()
    {
        if (process != null || !ValidateInputs()) return;
        logBox.Clear();
        var startInfo = new ProcessStartInfo();
        startInfo.FileName = pythonBox.Text;
        startInfo.Arguments = BuildArguments();
        startInfo.WorkingDirectory = Workspace();
        startInfo.UseShellExecute = false;
        startInfo.RedirectStandardOutput = true;
        startInfo.RedirectStandardError = true;
        startInfo.CreateNoWindow = true;

        AppendLog("> " + startInfo.FileName + " " + startInfo.Arguments + Environment.NewLine + Environment.NewLine);
        process = new Process();
        process.StartInfo = startInfo;
        process.EnableRaisingEvents = true;
        process.OutputDataReceived += delegate(object sender, DataReceivedEventArgs e) { if (e.Data != null) AppendLog(e.Data + Environment.NewLine); };
        process.ErrorDataReceived += delegate(object sender, DataReceivedEventArgs e) { if (e.Data != null) AppendLog(e.Data + Environment.NewLine); };
        process.Exited += delegate
        {
            int code = process.ExitCode;
            BeginInvoke((Action)(() =>
            {
                AppendLog(Environment.NewLine + "Process exited with code " + code + "." + Environment.NewLine);
                process.Dispose();
                process = null;
                runButton.Enabled = true;
                stopButton.Enabled = false;
            }));
        };
        runButton.Enabled = false;
        stopButton.Enabled = true;
        process.Start();
        process.BeginOutputReadLine();
        process.BeginErrorReadLine();
    }

    void StopProcess()
    {
        if (process == null) return;
        try { process.Kill(); } catch { }
        AppendLog(Environment.NewLine + "Stop requested." + Environment.NewLine);
    }

    void AppendLog(string text)
    {
        if (InvokeRequired)
        {
            BeginInvoke((Action)(() => AppendLog(text)));
            return;
        }
        logBox.AppendText(text);
        logBox.SelectionStart = logBox.TextLength;
        logBox.ScrollToCaret();
    }

    [STAThread]
    public static void Main()
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        Application.Run(new ProcessCallsWinGui());
    }
}
