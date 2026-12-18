Option Explicit
Dim shell, folder, result
Set shell = CreateObject("WScript.Shell")
folder = CreateObject("Scripting.FileSystemObject").GetParentFolderName(WScript.ScriptFullName)
shell.CurrentDirectory = folder
On Error Resume Next
result = shell.Run("cmd.exe /d /c node scripts\install.cjs > DevBaton-install.log 2>&1", 0, True)
If Err.Number <> 0 Or result <> 0 Then
  MsgBox "DevBaton setup failed. Check Node.js 24, npm and DevBaton-install.log in this folder.", 48, "DevBaton"
End If
