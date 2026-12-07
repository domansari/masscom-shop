[Setup]
AppId=MasscomShopOffline
AppName=Masscom Shop Offline
AppVersion=1.1.12
DefaultDirName={localappdata}\Programs\MasscomShop
DefaultGroupName=Masscom Shop
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir=..\dist
OutputBaseFilename=Masscom-Shop-Offline-Setup
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
SetupIconFile=shop-desktop.ico
CloseApplications=yes

[Files]
Source: "..\desktop-stage\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\Masscom Shop Offline"; Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\Launch-MasscomShop.ps1"""; WorkingDir: "{app}"; IconFilename: "{app}\desktop\shop-desktop.ico"; IconIndex: 0
Name: "{autodesktop}\Masscom Shop Offline"; Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\Launch-MasscomShop.ps1"""; WorkingDir: "{app}"; IconFilename: "{app}\desktop\shop-desktop.ico"; IconIndex: 0
