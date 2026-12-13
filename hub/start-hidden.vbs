' Starts the hub (node server.js) with no window, from this script's own folder.
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
shell.CurrentDirectory = fso.GetParentFolderName(WScript.ScriptFullName)
shell.Run "cmd /c node server.js 2>> hub-errors.log", 0, False
