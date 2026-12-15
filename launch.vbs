' BOTbuddy silent launcher.
' Opens the Electron desktop window directly, with NO console window left on screen.
' Electron main process already runs backend.ensure() (MongoDB + API) and shows a
' native error dialog on failure, so the old node launcher console is unnecessary.
Option Explicit

Dim fso, sh, root, desktopDir, distIndex, electronExe, cmdLine
Dim logPath, ts, f

Set fso = CreateObject("Scripting.FileSystemObject")
Set sh  = CreateObject("WScript.Shell")

root       = fso.GetParentFolderName(WScript.ScriptFullName)
desktopDir = fso.BuildPath(root, "desktop")
distIndex  = fso.BuildPath(desktopDir, "dist\index.html")
electronExe = fso.BuildPath(desktopDir, "node_modules\electron\dist\electron.exe")
logPath    = fso.BuildPath(fso.BuildPath(root, "data"), "launch.log")

' Write a launch marker BEFORE starting Electron. This proves the silent entry
' actually ran (used by the cmd.exe smoke test) and keeps troubleshooting possible.
ts = Year(Now) & "-" & Right("0" & Month(Now), 2) & "-" & Right("0" & Day(Now), 2) & " " & _
     Right("0" & Hour(Now), 2) & ":" & Right("0" & Minute(Now), 2) & ":" & Right("0" & Second(Now), 2)
On Error Resume Next
Set f = fso.OpenTextFile(logPath, 8, True)
f.WriteLine "[" & ts & "] === BOTbuddy silent launch (VBS -> Electron) ==="
f.Close
On Error GoTo 0

If Not fso.FileExists(distIndex) Then
  MsgBox "BOTbuddy: frontend build is missing." & vbCrLf & _
         "Please run: npm run build  (in " & desktopDir & ")", _
         vbExclamation, "BOTbuddy cannot start"
  WScript.Quit 1
End If

If Not fso.FileExists(electronExe) Then
  MsgBox "BOTbuddy: Electron is not installed." & vbCrLf & _
         "Please run: npm install  (in " & desktopDir & ")", _
         vbCritical, "BOTbuddy cannot start"
  WScript.Quit 1
End If

' Host may inject ELECTRON_RUN_AS_NODE; if left set, Electron degrades to plain
' Node and exits instantly (no window). Remove it only in this launcher process.
On Error Resume Next
sh.Environment("PROCESS").Remove "ELECTRON_RUN_AS_NODE"
On Error GoTo 0

' windowStyle = 1 (SW_SHOWNORMAL) is REQUIRED here.
' Electron is a GUI app with no console of its own; using 0 (SW_HIDE) passes
' SW_HIDE in STARTUPINFO and hides Electron's BrowserWindow on first launch —
' the process runs but no window appears until a second launch calls show().
' False = do not wait, so the hidden wscript host can exit immediately.
cmdLine = """" & electronExe & """ """ & desktopDir & """"
sh.Run cmdLine, 1, False
