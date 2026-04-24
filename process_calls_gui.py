#!/usr/bin/env python3
"""Small GUI launcher for process_calls.py."""

from __future__ import annotations

import queue
import subprocess
import sys
import threading
import tkinter as tk
from pathlib import Path
from tkinter import filedialog, messagebox, ttk


SCRIPT_DIR = Path(__file__).resolve().parent
PROCESS_SCRIPT = SCRIPT_DIR / "process_calls.py"
WORKER_ARG = "--process-calls-worker"


class ProcessCallsGui(tk.Tk):
    def __init__(self) -> None:
        super().__init__()
        self.title("Livestream Call Processor")
        self.geometry("980x720")
        self.minsize(860, 620)

        self.log_queue: queue.Queue[str | None] = queue.Queue()
        self.process: subprocess.Popen[str] | None = None

        self.workspace_var = tk.StringVar(value=str(SCRIPT_DIR))
        self.json_var = tk.StringVar()
        self.video_var = tk.StringVar()
        self.output_var = tk.StringVar(value=str(SCRIPT_DIR / "processed_calls"))
        self.fps_var = tk.StringVar(value="60000/1001")
        self.ffmpeg_var = tk.StringVar(value="ffmpeg")
        self.auto_editor_var = tk.StringVar(value="auto-editor")
        self.auto_export_var = tk.StringVar(value="final-cut-pro")
        self.auto_args_var = tk.StringVar()
        self.crf_var = tk.StringVar(value="18")
        self.preset_var = tk.StringVar(value="veryfast")
        self.aac_bitrate_var = tk.StringVar(value="192k")
        self.mp3_quality_var = tk.StringVar(value="2")
        self.path_url_mode_var = tk.StringVar(value="auto")
        self.skip_auto_var = tk.BooleanVar(value=False)
        self.skip_existing_var = tk.BooleanVar(value=True)
        self.dry_run_var = tk.BooleanVar(value=False)

        self._build_ui()
        self.after(100, self._drain_log_queue)

    def _build_ui(self) -> None:
        self.columnconfigure(0, weight=1)
        self.rowconfigure(2, weight=1)

        header = ttk.Frame(self, padding=(12, 12, 12, 6))
        header.grid(row=0, column=0, sticky="ew")
        header.columnconfigure(1, weight=1)
        ttk.Label(header, text="Livestream Call Processor", font=("", 16, "bold")).grid(row=0, column=0, columnspan=3, sticky="w")
        ttk.Label(header, text="Pick the exported JSON and downloaded livestream video, then run the local pipeline.").grid(
            row=1, column=0, columnspan=3, sticky="w", pady=(2, 0)
        )

        form = ttk.LabelFrame(self, text="Inputs", padding=12)
        form.grid(row=1, column=0, sticky="ew", padx=12, pady=6)
        form.columnconfigure(1, weight=1)

        self._path_row(form, 0, "Working folder", self.workspace_var, self.choose_workspace)
        self._path_row(form, 1, "Export JSON", self.json_var, self.choose_json)
        self._path_row(form, 2, "Video file", self.video_var, self.choose_video)
        self._path_row(form, 3, "Output folder", self.output_var, self.choose_output)

        options = ttk.LabelFrame(self, text="Options", padding=12)
        options.grid(row=2, column=0, sticky="nsew", padx=12, pady=6)
        options.columnconfigure(1, weight=1)
        options.columnconfigure(3, weight=1)

        self._entry(options, 0, 0, "FPS", self.fps_var)
        self._entry(options, 0, 2, "ffmpeg", self.ffmpeg_var)
        self._entry(options, 1, 0, "auto-editor", self.auto_editor_var)
        self._entry(options, 1, 2, "auto export", self.auto_export_var)
        self._entry(options, 2, 0, "auto args", self.auto_args_var, colspan=3)
        self._entry(options, 3, 0, "CRF", self.crf_var)
        self._entry(options, 3, 2, "x264 preset", self.preset_var)
        self._entry(options, 4, 0, "AAC bitrate", self.aac_bitrate_var)
        self._entry(options, 4, 2, "MP3 quality", self.mp3_quality_var)

        ttk.Label(options, text="path URL mode").grid(row=5, column=0, sticky="w", pady=4)
        ttk.Combobox(
            options,
            textvariable=self.path_url_mode_var,
            values=("auto", "normal", "short"),
            state="readonly",
            width=14,
        ).grid(row=5, column=1, sticky="w", pady=4)

        checks = ttk.Frame(options)
        checks.grid(row=6, column=0, columnspan=4, sticky="w", pady=(8, 2))
        ttk.Checkbutton(checks, text="Skip existing generated files", variable=self.skip_existing_var).grid(row=0, column=0, sticky="w", padx=(0, 18))
        ttk.Checkbutton(checks, text="Skip auto-editor", variable=self.skip_auto_var).grid(row=0, column=1, sticky="w", padx=(0, 18))
        ttk.Checkbutton(checks, text="Dry run", variable=self.dry_run_var).grid(row=0, column=2, sticky="w")

        log_frame = ttk.LabelFrame(self, text="Run Log", padding=8)
        log_frame.grid(row=3, column=0, sticky="nsew", padx=12, pady=6)
        log_frame.columnconfigure(0, weight=1)
        log_frame.rowconfigure(0, weight=1)
        self.rowconfigure(3, weight=1)

        self.log_text = tk.Text(log_frame, height=14, wrap="word", state="disabled")
        self.log_text.grid(row=0, column=0, sticky="nsew")
        scrollbar = ttk.Scrollbar(log_frame, orient="vertical", command=self.log_text.yview)
        scrollbar.grid(row=0, column=1, sticky="ns")
        self.log_text.configure(yscrollcommand=scrollbar.set)

        actions = ttk.Frame(self, padding=(12, 6, 12, 12))
        actions.grid(row=4, column=0, sticky="ew")
        actions.columnconfigure(0, weight=1)
        self.run_button = ttk.Button(actions, text="Process", command=self.start_process)
        self.run_button.grid(row=0, column=1, padx=(8, 0))
        self.stop_button = ttk.Button(actions, text="Stop", command=self.stop_process, state="disabled")
        self.stop_button.grid(row=0, column=2, padx=(8, 0))

    def _path_row(self, parent: ttk.Frame, row: int, label: str, var: tk.StringVar, command) -> None:
        ttk.Label(parent, text=label).grid(row=row, column=0, sticky="w", pady=4)
        ttk.Entry(parent, textvariable=var).grid(row=row, column=1, sticky="ew", padx=(8, 8), pady=4)
        ttk.Button(parent, text="Browse", command=command).grid(row=row, column=2, sticky="e", pady=4)

    def _entry(self, parent: ttk.Frame, row: int, col: int, label: str, var: tk.StringVar, colspan: int = 1) -> None:
        ttk.Label(parent, text=label).grid(row=row, column=col, sticky="w", pady=4)
        ttk.Entry(parent, textvariable=var).grid(row=row, column=col + 1, columnspan=colspan, sticky="ew", padx=(8, 18), pady=4)

    def workspace(self) -> Path:
        return Path(self.workspace_var.get()).expanduser().resolve(strict=False)

    def choose_workspace(self) -> None:
        selected = filedialog.askdirectory(title="Choose working folder", initialdir=self.workspace_var.get() or str(SCRIPT_DIR))
        if selected:
            self.workspace_var.set(selected)
            if not self.output_var.get():
                self.output_var.set(str(Path(selected) / "processed_calls"))

    def choose_json(self) -> None:
        selected = filedialog.askopenfilename(
            title="Choose exported JSON",
            initialdir=str(self.workspace()),
            filetypes=(("JSON files", "*.json"), ("All files", "*.*")),
        )
        if selected:
            self.json_var.set(selected)

    def choose_video(self) -> None:
        selected = filedialog.askopenfilename(
            title="Choose livestream video",
            initialdir=str(self.workspace()),
            filetypes=(("Video files", "*.mp4 *.mov *.mkv *.webm *.m4v"), ("All files", "*.*")),
        )
        if selected:
            self.video_var.set(selected)

    def choose_output(self) -> None:
        selected = filedialog.askdirectory(title="Choose output folder", initialdir=self.output_var.get() or str(self.workspace()))
        if selected:
            self.output_var.set(selected)

    def command(self) -> list[str]:
        args = [
            self.json_var.get(),
            self.video_var.get(),
            "--out-dir",
            self.output_var.get(),
            "--fps",
            self.fps_var.get(),
            "--ffmpeg-bin",
            self.ffmpeg_var.get(),
            "--auto-editor-bin",
            self.auto_editor_var.get(),
            "--auto-editor-export",
            self.auto_export_var.get(),
            "--auto-editor-args",
            self.auto_args_var.get(),
            "--crf",
            self.crf_var.get(),
            "--x264-preset",
            self.preset_var.get(),
            "--aac-bitrate",
            self.aac_bitrate_var.get(),
            "--mp3-quality",
            self.mp3_quality_var.get(),
            "--path-url-mode",
            self.path_url_mode_var.get(),
            *(["--skip-auto-editor"] if self.skip_auto_var.get() else []),
            *(["--skip-existing"] if self.skip_existing_var.get() else []),
            *(["--dry-run"] if self.dry_run_var.get() else []),
        ]

        if getattr(sys, "frozen", False):
            return [sys.executable, WORKER_ARG, *args]
        return [sys.executable, str(PROCESS_SCRIPT), *args]

    def validate(self) -> bool:
        if not PROCESS_SCRIPT.exists():
            if not getattr(sys, "frozen", False):
                messagebox.showerror("Missing script", f"Could not find {PROCESS_SCRIPT}")
                return False
        if not self.json_var.get() or not Path(self.json_var.get()).exists():
            messagebox.showerror("Missing JSON", "Choose an exported JSON file.")
            return False
        if not self.video_var.get() or not Path(self.video_var.get()).exists():
            messagebox.showerror("Missing video", "Choose the downloaded livestream video file.")
            return False
        return True

    def start_process(self) -> None:
        if self.process is not None:
            return
        if not self.validate():
            return

        self._clear_log()
        cmd = self.command()
        self._append_log("> " + subprocess.list2cmdline(cmd) + "\n\n")
        self.run_button.configure(state="disabled")
        self.stop_button.configure(state="normal")

        thread = threading.Thread(target=self._run_process, args=(cmd,), daemon=True)
        thread.start()

    def _run_process(self, cmd: list[str]) -> None:
        try:
            self.process = subprocess.Popen(
                cmd,
                cwd=str(self.workspace()),
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                encoding="utf-8",
                errors="replace",
                bufsize=1,
            )
            assert self.process.stdout is not None
            for line in self.process.stdout:
                self.log_queue.put(line)
            code = self.process.wait()
            self.log_queue.put(f"\nProcess exited with code {code}.\n")
        except Exception as exc:
            self.log_queue.put(f"\nERROR: {exc}\n")
        finally:
            self.process = None
            self.log_queue.put(None)

    def stop_process(self) -> None:
        if self.process is not None:
            self.process.terminate()
            self._append_log("\nStop requested.\n")

    def _clear_log(self) -> None:
        self.log_text.configure(state="normal")
        self.log_text.delete("1.0", "end")
        self.log_text.configure(state="disabled")

    def _append_log(self, text: str) -> None:
        self.log_text.configure(state="normal")
        self.log_text.insert("end", text)
        self.log_text.see("end")
        self.log_text.configure(state="disabled")

    def _drain_log_queue(self) -> None:
        try:
            while True:
                item = self.log_queue.get_nowait()
                if item is None:
                    self.run_button.configure(state="normal")
                    self.stop_button.configure(state="disabled")
                else:
                    self._append_log(item)
        except queue.Empty:
            pass
        self.after(100, self._drain_log_queue)


def main() -> int:
    if len(sys.argv) > 1 and sys.argv[1] == WORKER_ARG:
        import process_calls

        sys.argv = ["process_calls.py", *sys.argv[2:]]
        return process_calls.main()

    app = ProcessCallsGui()
    app.mainloop()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
