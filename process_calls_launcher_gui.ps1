Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$processScript = Join-Path $scriptDir "process_calls.py"
$settingsPath = Join-Path $scriptDir "process_calls_launcher_settings.json"

function Load-Settings {
    if (Test-Path $settingsPath) {
        try {
            return Get-Content -Raw -LiteralPath $settingsPath | ConvertFrom-Json
        } catch {
            return $null
        }
    }
    return $null
}

function Save-Settings {
    $settings = [ordered]@{
        defaultFolder = $defaultFolderBox.Text
        outputFolder = $outBox.Text
        audioFile = $audioBox.Text
    }
    $settings | ConvertTo-Json | Set-Content -LiteralPath $settingsPath -Encoding UTF8
}

function First-File($folder, [string[]]$patterns) {
    if (-not (Test-Path $folder)) { return "" }
    $files = foreach ($pattern in $patterns) {
        Get-ChildItem -LiteralPath $folder -Filter $pattern -File -ErrorAction SilentlyContinue
    }
    $first = $files | Sort-Object Name | Select-Object -First 1
    if ($first) { return $first.FullName }
    return ""
}

function Auto-Select-Inputs {
    $folder = $defaultFolderBox.Text
    $firstJson = First-File $folder @("*.json")
    $firstVideo = First-File $folder @("*.mp4", "*.mov", "*.mkv", "*.webm", "*.m4v")
    $firstAudio = First-File $folder @("*.m4a", "*.aac", "*.mp3", "*.wav")
    if ($firstJson) { $jsonBox.Text = $firstJson }
    if ($firstVideo) { $videoBox.Text = $firstVideo }
    if ($firstAudio) { $audioBox.Text = $firstAudio }
}

function New-Label($text, $x, $y) {
    $label = New-Object System.Windows.Forms.Label
    $label.Text = $text
    $label.Location = New-Object System.Drawing.Point($x, $y)
    $label.Size = New-Object System.Drawing.Size(120, 22)
    return $label
}

function New-TextBox($text, $x, $y, $w) {
    $box = New-Object System.Windows.Forms.TextBox
    $box.Text = $text
    $box.Location = New-Object System.Drawing.Point($x, $y)
    $box.Size = New-Object System.Drawing.Size($w, 22)
    return $box
}

function New-Button($text, $x, $y, $w) {
    $button = New-Object System.Windows.Forms.Button
    $button.Text = $text
    $button.Location = New-Object System.Drawing.Point($x, $y)
    $button.Size = New-Object System.Drawing.Size($w, 26)
    return $button
}

function Quote-Arg($value) {
    $text = [string]$value
    if ($text.Contains(" ") -or $text.Contains('"')) {
        return '"' + $text.Replace('"', '\"') + '"'
    }
    return $text
}

$form = New-Object System.Windows.Forms.Form
$form.Text = "Livestream Call Processor"
$form.Size = New-Object System.Drawing.Size(960, 760)
$form.MinimumSize = New-Object System.Drawing.Size(820, 660)
$form.StartPosition = "CenterScreen"

$darkBack = [System.Drawing.Color]::FromArgb(18, 22, 28)
$panelBack = [System.Drawing.Color]::FromArgb(28, 34, 43)
$fieldBack = [System.Drawing.Color]::FromArgb(13, 17, 23)
$textColor = [System.Drawing.Color]::FromArgb(235, 240, 247)
$mutedColor = [System.Drawing.Color]::FromArgb(158, 169, 183)
$buttonBack = [System.Drawing.Color]::FromArgb(46, 57, 72)
$accentBack = [System.Drawing.Color]::FromArgb(42, 95, 164)
$form.BackColor = $darkBack

function Set-DarkControl($control) {
    if ($control -is [System.Windows.Forms.TextBox] -or $control -is [System.Windows.Forms.RichTextBox]) {
        $control.BackColor = $fieldBack
        $control.ForeColor = $textColor
        $control.BorderStyle = [System.Windows.Forms.BorderStyle]::FixedSingle
    } elseif ($control -is [System.Windows.Forms.Button]) {
        $control.BackColor = $buttonBack
        $control.ForeColor = $textColor
        $control.FlatStyle = [System.Windows.Forms.FlatStyle]::Flat
        $control.FlatAppearance.BorderColor = [System.Drawing.Color]::FromArgb(79, 91, 110)
    } elseif ($control -is [System.Windows.Forms.CheckBox]) {
        $control.BackColor = $darkBack
        $control.ForeColor = $textColor
    } elseif ($control -is [System.Windows.Forms.Label]) {
        $control.BackColor = [System.Drawing.Color]::Transparent
        $control.ForeColor = $mutedColor
    }
}

$title = New-Object System.Windows.Forms.Label
$title.Text = "Livestream Call Processor"
$title.Font = New-Object System.Drawing.Font($title.Font.FontFamily, 16, [System.Drawing.FontStyle]::Bold)
$title.Location = New-Object System.Drawing.Point(14, 12)
$title.Size = New-Object System.Drawing.Size(500, 30)
$title.ForeColor = $textColor
$form.Controls.Add($title)

$savedSettings = Load-Settings
$initialDefaultFolder = if ($savedSettings -and $savedSettings.defaultFolder) { [string]$savedSettings.defaultFolder } else { $scriptDir }
$initialOutputFolder = if ($savedSettings -and $savedSettings.outputFolder) { [string]$savedSettings.outputFolder } else { Join-Path $scriptDir "processed_calls" }
$initialAudioFile = if ($savedSettings -and $savedSettings.audioFile) { [string]$savedSettings.audioFile } else { "" }

$defaultFolderBox = New-TextBox $initialDefaultFolder 140 58 670
$jsonBox = New-TextBox "" 140 90 670
$videoBox = New-TextBox "" 140 122 670
$audioBox = New-TextBox $initialAudioFile 140 154 670
$outBox = New-TextBox $initialOutputFolder 140 186 670
$fpsBox = New-TextBox "60000/1001" 140 230 160
$pythonBox = New-TextBox "python" 140 262 160
$autoArgsBox = New-TextBox "" 140 294 670

$skipExistingBox = New-Object System.Windows.Forms.CheckBox
$skipExistingBox.Text = "Skip existing generated files"
$skipExistingBox.Checked = $true
$skipExistingBox.Location = New-Object System.Drawing.Point(140, 332)
$skipExistingBox.Size = New-Object System.Drawing.Size(220, 24)

$skipAutoBox = New-Object System.Windows.Forms.CheckBox
$skipAutoBox.Text = "Skip auto-editor"
$skipAutoBox.Location = New-Object System.Drawing.Point(370, 332)
$skipAutoBox.Size = New-Object System.Drawing.Size(140, 24)

$dryRunBox = New-Object System.Windows.Forms.CheckBox
$dryRunBox.Text = "Dry run"
$dryRunBox.Location = New-Object System.Drawing.Point(520, 332)
$dryRunBox.Size = New-Object System.Drawing.Size(100, 24)

$logBox = New-Object System.Windows.Forms.RichTextBox
$logBox.Location = New-Object System.Drawing.Point(14, 382)
$logBox.Size = New-Object System.Drawing.Size(910, 270)
$logBox.Anchor = "Left,Right,Top,Bottom"
$logBox.ReadOnly = $true
$logBox.Font = New-Object System.Drawing.Font("Consolas", 9)

$runButton = New-Button "Process" 704 672 100
$stopButton = New-Button "Stop" 814 672 100
$stopButton.Enabled = $false
$runButton.Anchor = "Right,Bottom"
$stopButton.Anchor = "Right,Bottom"

$form.Controls.Add((New-Label "Default folder" 14 60))
$form.Controls.Add((New-Label "Export JSON" 14 92))
$form.Controls.Add((New-Label "Video file" 14 124))
$form.Controls.Add((New-Label "Audio file" 14 156))
$form.Controls.Add((New-Label "Output folder" 14 188))
$form.Controls.Add((New-Label "FPS" 14 232))
$form.Controls.Add((New-Label "Python command" 14 264))
$form.Controls.Add((New-Label "auto-editor args" 14 296))

$form.Controls.Add($defaultFolderBox)
$form.Controls.Add($jsonBox)
$form.Controls.Add($videoBox)
$form.Controls.Add($audioBox)
$form.Controls.Add($outBox)
$form.Controls.Add($fpsBox)
$form.Controls.Add($pythonBox)
$form.Controls.Add($autoArgsBox)
$form.Controls.Add($skipExistingBox)
$form.Controls.Add($skipAutoBox)
$form.Controls.Add($dryRunBox)
$form.Controls.Add($logBox)
$form.Controls.Add($runButton)
$form.Controls.Add($stopButton)

$defaultBrowse = New-Button "Browse" 820 56 90
$jsonBrowse = New-Button "Browse" 820 88 90
$videoBrowse = New-Button "Browse" 820 120 90
$audioBrowse = New-Button "Browse" 820 152 90
$outBrowse = New-Button "Browse" 820 184 90
$form.Controls.Add($defaultBrowse)
$form.Controls.Add($jsonBrowse)
$form.Controls.Add($videoBrowse)
$form.Controls.Add($audioBrowse)
$form.Controls.Add($outBrowse)

@(
    $defaultFolderBox, $jsonBox, $videoBox, $audioBox, $outBox, $fpsBox, $pythonBox, $autoArgsBox,
    $skipExistingBox, $skipAutoBox, $dryRunBox, $logBox,
    $runButton, $stopButton, $defaultBrowse, $jsonBrowse, $videoBrowse, $audioBrowse, $outBrowse
) | ForEach-Object { Set-DarkControl $_ }

$runButton.BackColor = $accentBack

foreach ($control in $form.Controls) {
    if ($control -is [System.Windows.Forms.Label]) {
        Set-DarkControl $control
    }
}

$defaultBrowse.Add_Click({
    $dialog = New-Object System.Windows.Forms.FolderBrowserDialog
    $dialog.SelectedPath = $defaultFolderBox.Text
    if ($dialog.ShowDialog($form) -eq [System.Windows.Forms.DialogResult]::OK) {
        $defaultFolderBox.Text = $dialog.SelectedPath
        if ([string]::IsNullOrWhiteSpace($outBox.Text) -or -not (Test-Path $outBox.Text)) {
            $outBox.Text = Join-Path $dialog.SelectedPath "processed_calls"
        }
        Auto-Select-Inputs
        Save-Settings
    }
})

$jsonBrowse.Add_Click({
    $dialog = New-Object System.Windows.Forms.OpenFileDialog
    $dialog.InitialDirectory = $defaultFolderBox.Text
    $dialog.Filter = "JSON files (*.json)|*.json|All files (*.*)|*.*"
    if ($dialog.ShowDialog($form) -eq [System.Windows.Forms.DialogResult]::OK) {
        $jsonBox.Text = $dialog.FileName
    }
})

$videoBrowse.Add_Click({
    $dialog = New-Object System.Windows.Forms.OpenFileDialog
    $dialog.InitialDirectory = $defaultFolderBox.Text
    $dialog.Filter = "Video files|*.mp4;*.mov;*.mkv;*.webm;*.m4v|All files (*.*)|*.*"
    if ($dialog.ShowDialog($form) -eq [System.Windows.Forms.DialogResult]::OK) {
        $videoBox.Text = $dialog.FileName
    }
})

$audioBrowse.Add_Click({
    $dialog = New-Object System.Windows.Forms.OpenFileDialog
    $dialog.InitialDirectory = $defaultFolderBox.Text
    $dialog.Filter = "Audio files|*.m4a;*.aac;*.mp3;*.wav|All files (*.*)|*.*"
    if ($dialog.ShowDialog($form) -eq [System.Windows.Forms.DialogResult]::OK) {
        $audioBox.Text = $dialog.FileName
        Save-Settings
    }
})

$outBrowse.Add_Click({
    $dialog = New-Object System.Windows.Forms.FolderBrowserDialog
    $dialog.SelectedPath = $outBox.Text
    if ($dialog.ShowDialog($form) -eq [System.Windows.Forms.DialogResult]::OK) {
        $outBox.Text = $dialog.SelectedPath
        Save-Settings
    }
})

$defaultFolderBox.Add_Leave({
    if (Test-Path $defaultFolderBox.Text) {
        Auto-Select-Inputs
        Save-Settings
    }
})

$outBox.Add_Leave({
    Save-Settings
})

$audioBox.Add_Leave({
    Save-Settings
})

$script:process = $null
$script:logFile = $null
$script:runBat = $null
$script:logPosition = 0

function Append-Log($text) {
    if ($logBox.InvokeRequired) {
        $logBox.BeginInvoke([Action[string]]{ param($line) Append-Log $line }, $text) | Out-Null
        return
    }
    $logBox.AppendText($text)
    $logBox.SelectionStart = $logBox.TextLength
    $logBox.ScrollToCaret()
}

function Read-NewLogText {
    if (-not $script:logFile -or -not (Test-Path $script:logFile)) {
        return ""
    }

    $stream = $null
    $reader = $null
    try {
        $stream = [System.IO.File]::Open($script:logFile, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::ReadWrite)
        if ($script:logPosition -gt $stream.Length) {
            $script:logPosition = 0
        }
        [void]$stream.Seek($script:logPosition, [System.IO.SeekOrigin]::Begin)
        $reader = New-Object System.IO.StreamReader($stream, [System.Text.Encoding]::UTF8)
        $text = $reader.ReadToEnd()
        $script:logPosition = $stream.Position
        return $text
    } catch {
        return ""
    } finally {
        if ($reader) { $reader.Dispose() }
        elseif ($stream) { $stream.Dispose() }
    }
}

$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 300
$timer.Add_Tick({
    $text = Read-NewLogText
    if ($text) {
        Append-Log $text
    }

    if ($script:process -and $script:process.HasExited) {
        $text = Read-NewLogText
        if ($text) {
            Append-Log $text
        }
        $timer.Stop()
        $script:process.Dispose()
        $script:process = $null
        $runButton.Enabled = $true
        $stopButton.Enabled = $false
        if ($script:runBat -and (Test-Path $script:runBat)) {
            Remove-Item -LiteralPath $script:runBat -Force -ErrorAction SilentlyContinue
        }
    }
})

$runButton.Add_Click({
    if (-not (Test-Path $processScript)) {
        [System.Windows.Forms.MessageBox]::Show($form, "process_calls.py must be next to this launcher.", "Missing script", "OK", "Error") | Out-Null
        return
    }
    if (-not (Test-Path $jsonBox.Text)) {
        [System.Windows.Forms.MessageBox]::Show($form, "Choose an exported JSON file.", "Missing JSON", "OK", "Error") | Out-Null
        return
    }
    if (-not (Test-Path $videoBox.Text)) {
        [System.Windows.Forms.MessageBox]::Show($form, "Choose a livestream video file.", "Missing video", "OK", "Error") | Out-Null
        return
    }
    $audioPath = $audioBox.Text.Trim()
    if ($audioPath -and -not (Test-Path $audioPath)) {
        [System.Windows.Forms.MessageBox]::Show($form, "Choose an audio file that exists, or clear the audio field to use the old single-file mode.", "Missing audio", "OK", "Error") | Out-Null
        return
    }

    $argsList = @(
        (Quote-Arg $processScript),
        (Quote-Arg $jsonBox.Text),
        (Quote-Arg $videoBox.Text),
        "--out-dir", (Quote-Arg $outBox.Text),
        "--fps", (Quote-Arg $fpsBox.Text)
    )
    if ($audioPath) {
        $argsList += "--source-audio"
        $argsList += (Quote-Arg $audioPath)
    }
    if (-not [string]::IsNullOrWhiteSpace($autoArgsBox.Text)) {
        $argsList += "--auto-editor-args"
        $argsList += (Quote-Arg $autoArgsBox.Text)
    }
    if ($skipExistingBox.Checked) { $argsList += "--skip-existing" }
    if ($skipAutoBox.Checked) { $argsList += "--skip-auto-editor" }
    if ($dryRunBox.Checked) { $argsList += "--dry-run" }

    Save-Settings

    $logBox.Clear()
    Append-Log ("> " + $pythonBox.Text + " " + ($argsList -join " ") + [Environment]::NewLine + [Environment]::NewLine)

    $script:logFile = Join-Path ([System.IO.Path]::GetTempPath()) ("process_calls_" + [Guid]::NewGuid().ToString("N") + ".log")
    $script:runBat = Join-Path ([System.IO.Path]::GetTempPath()) ("process_calls_" + [Guid]::NewGuid().ToString("N") + ".bat")
    $script:logPosition = 0
    "" | Set-Content -LiteralPath $script:logFile -Encoding UTF8
    Append-Log ("Worker script: " + $script:runBat + [Environment]::NewLine)
    Append-Log ("Worker log: " + $script:logFile + [Environment]::NewLine)
    Append-Log ("Starting worker..." + [Environment]::NewLine + [Environment]::NewLine)

    $workerCommand = $pythonBox.Text + " " + ($argsList -join " ")
    $bat = @(
        "@echo off",
        ("cd /d " + (Quote-Arg $defaultFolderBox.Text)),
        "set PYTHONUNBUFFERED=1",
        ("echo Working directory: %CD% > " + (Quote-Arg $script:logFile)),
        ("echo Command: " + $workerCommand + " >> " + (Quote-Arg $script:logFile)),
        ("echo. >> " + (Quote-Arg $script:logFile)),
        ($workerCommand + " >> " + (Quote-Arg $script:logFile) + " 2>&1"),
        "set CODE=%ERRORLEVEL%",
        ("echo. >> " + (Quote-Arg $script:logFile)),
        ("echo Process exited with code %CODE%. >> " + (Quote-Arg $script:logFile)),
        "exit /b %CODE%"
    )
    $bat | Set-Content -LiteralPath $script:runBat -Encoding ASCII

    $startInfo = New-Object System.Diagnostics.ProcessStartInfo
    $startInfo.FileName = "cmd.exe"
    $startInfo.Arguments = "/d /c " + (Quote-Arg $script:runBat)
    $startInfo.WorkingDirectory = $scriptDir
    $startInfo.UseShellExecute = $false
    $startInfo.RedirectStandardOutput = $false
    $startInfo.RedirectStandardError = $false
    $startInfo.CreateNoWindow = $true

    $script:process = New-Object System.Diagnostics.Process
    $script:process.StartInfo = $startInfo

    $runButton.Enabled = $false
    $stopButton.Enabled = $true
    try {
        $script:process.Start() | Out-Null
        $timer.Start()
    } catch {
        Append-Log ("ERROR: " + $_.Exception.Message + [Environment]::NewLine)
        $runButton.Enabled = $true
        $stopButton.Enabled = $false
        $script:process = $null
    }
})

$stopButton.Add_Click({
    if ($script:process -and -not $script:process.HasExited) {
        Start-Process -FilePath "taskkill" -ArgumentList "/PID $($script:process.Id) /T /F" -WindowStyle Hidden -Wait
        Append-Log ([Environment]::NewLine + "Stop requested." + [Environment]::NewLine)
    }
})

Auto-Select-Inputs

[void]$form.ShowDialog()
