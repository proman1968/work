; Инсталлятор ODANT-WORK (Windows x64, одиночная машина). Inno Setup 7.
; Решения продукта: installer/NOTES.md, installer/windows/NOTES.md.
; Логика скачивания/проверки/распаковки — bootstrap.ps1; здесь UI и оркестрация.
; Сборка: docker run --rm -i -v "$PWD:/work" amake/innosetup work.iss (IS 7.1.1, см. README.md).

#define MyAppName "ODANT-WORK"
#define MyAppVersion "1.0.0"
#define MyAppPublisher "ODANT"
#define MyAppURL "http://localhost:8001/"

[Setup]
AppId={{7F3A9B2C-1D4E-4F5A-8B6C-2E9D0A1B2C3D}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppPublisher={#MyAppPublisher}
AppPublisherURL={#MyAppURL}
DefaultDirName={code:GetDefaultDir}
DefaultGroupName={#MyAppName}
PrivilegesRequired=admin
PrivilegesRequiredOverridesAllowed=dialog
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
DisableProgramGroupPage=yes
DisableDirPage=no
OutputDir=output
OutputBaseFilename=ODANT-WORK-Setup
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
SetupLogging=yes
UninstallDisplayIcon={app}\data\logo.ico

[Languages]
Name: "ru"; MessagesFile: "compiler:Languages\Russian.isl"

[Files]
Source: "bootstrap.ps1"; DestDir: "{tmp}"; Flags: deleteafterinstall
Source: "build.json"; DestDir: "{tmp}"; Flags: deleteafterinstall

[Icons]
Name: "{group}\Запуск WORK"; Filename: "{app}\data\start.bat"
Name: "{group}\Остановка WORK"; Filename: "{app}\data\stop.bat"
Name: "{group}\Статус WORK"; Filename: "{app}\data\autostart.bat"; Parameters: "status"

[Run]
Filename: "{#MyAppURL}"; Description: "Открыть WORK в браузере"; Flags: postinstall shellexec nowait skipifsilent

[UninstallRun]
Filename: "{app}\data\stop.bat"; RunOnceId: "StopWork"
Filename: "{app}\data\autostart.bat"; Parameters: "remove"; RunOnceId: "RemoveAutostart"

[UninstallDelete]
Type: filesandordirs; Name: "{app}\bin"

[Code]
var
  ModePage: TInputOptionWizardPage;
  NodeSourcePage: TInputOptionWizardPage;
  NodePathPage: TInputFileWizardPage;
  AutostartPage: TInputOptionWizardPage;
  RemoveDataPage: TInputOptionWizardPage;

function GetDefaultDir(Param: String): String;
begin
  if IsAdminInstallMode then
    Result := ExpandConstant('{sd}\ODANT-WORK')
  else
    Result := ExpandConstant('{localappdata}\ODANT-WORK');
end;

procedure InitializeWizard;
begin
  ModePage := CreateInputOptionPage(wpSelectDir,
    'Режим установки', 'Выберите режим установки ODANT-WORK',
    'По умолчанию — служба с приватным Node, без лишних вопросов. Расширенный — выбор источника Node и вида автозапуска.',
    True, False);
  ModePage.Add('По умолчанию (рекомендуется)');
  ModePage.Add('Расширенный');
  ModePage.SelectedValueIndex := 0;

  NodeSourcePage := CreateInputOptionPage(ModePage.ID,
    'Источник Node.js', 'Откуда взять Node.js',
    'Приватный рантайм ставится в install_root\bin и не затрагивает системный Node.',
    True, False);
  NodeSourcePage.Add('Установить приватный Node (рекомендуется)');
  NodeSourcePage.Add('Использовать системный Node из PATH');
  NodeSourcePage.Add('Указать полный путь к node.exe');
  NodeSourcePage.SelectedValueIndex := 0;

  NodePathPage := CreateInputFilePage(NodeSourcePage.ID,
    'Путь к node.exe', 'Укажите node.exe',
    'Выберите исполняемый файл node.exe установленной версии (>= 22).');
  NodePathPage.Add('node.exe:', 'node.exe|node.exe', 'exe');

  AutostartPage := CreateInputOptionPage(NodePathPage.ID,
    'Автозапуск', 'Как запускать WORK при старте системы',
    'Служба и ONSTART работают до входа пользователя и требуют прав администратора.',
    True, False);
  if IsAdminInstallMode then
  begin
    AutostartPage.Add('Служба Windows (WinSW, до входа)');
    AutostartPage.Add('Задача ONSTART (до входа)');
    AutostartPage.Add('Задача ONLOGON (при входе)');
    AutostartPage.Add('Без автозапуска');
  end
  else
  begin
    AutostartPage.Add('Задача ONLOGON (при входе)');
    AutostartPage.Add('Без автозапуска');
  end;
  AutostartPage.SelectedValueIndex := 0;
end;

function ShouldSkipPage(PageID: Integer): Boolean;
begin
  Result := False;
  if (PageID = NodeSourcePage.ID) or (PageID = NodePathPage.ID) or (PageID = AutostartPage.ID) then
    Result := ModePage.SelectedValueIndex <> 1;
  if PageID = NodePathPage.ID then
    Result := Result or (NodeSourcePage.SelectedValueIndex <> 2);
end;

function NextButtonClick(CurPageID: Integer): Boolean;
begin
  Result := True;
  if CurPageID = NodePathPage.ID then
  begin
    if not FileExists(NodePathPage.Values[0]) then
    begin
      MsgBox('Укажите существующий node.exe.', mbError, MB_OK);
      Result := False;
    end;
  end;
end;

function ReadFileTail(const Path: String; MaxChars: Integer): String;
var
  S: AnsiString;
begin
  Result := '';
  if LoadStringFromFile(Path, S) then
  begin
    Result := String(S);
    if Length(Result) > MaxChars then
      Result := Copy(Result, Length(Result) - MaxChars + 1, MaxChars);
  end;
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  Params, ModeStr, NodeSourceStr, AutostartStr, ScriptPath, LogPath: String;
  ResultCode: Integer;
begin
  if CurStep <> ssPostInstall then
    Exit;

  if ModePage.SelectedValueIndex = 1 then ModeStr := 'extended' else ModeStr := 'default';

  if ModePage.SelectedValueIndex <> 1 then
    NodeSourceStr := 'private'
  else
    case NodeSourcePage.SelectedValueIndex of
      0: NodeSourceStr := 'private';
      1: NodeSourceStr := 'system-auto';
      2: NodeSourceStr := 'system-path';
    end;

  if ModePage.SelectedValueIndex <> 1 then
    AutostartStr := 'service'
  else if IsAdminInstallMode then
    case AutostartPage.SelectedValueIndex of
      0: AutostartStr := 'service';
      1: AutostartStr := 'onstart';
      2: AutostartStr := 'onlogon';
      3: AutostartStr := 'none';
    end
  else
    case AutostartPage.SelectedValueIndex of
      0: AutostartStr := 'onlogon';
      1: AutostartStr := 'none';
    end;

  ScriptPath := ExpandConstant('{tmp}\bootstrap.ps1');
  LogPath := ExpandConstant('{tmp}\bootstrap.log');
  Params := '-NoProfile -ExecutionPolicy Bypass -File "' + ScriptPath + '"' +
    ' -InstallRoot "' + ExpandConstant('{app}') + '"' +
    ' -Mode ' + ModeStr +
    ' -NodeSource ' + NodeSourceStr +
    ' -AutostartType ' + AutostartStr;
  if NodeSourceStr = 'system-path' then
    Params := Params + ' -SystemNodePath "' + NodePathPage.Values[0] + '"';

  Log('[WORK] bootstrap: ' + Params);
  DeleteFile(LogPath);
  if not Exec('cmd.exe', '/c powershell.exe ' + Params + ' > "' + LogPath + '" 2>&1', '', SW_HIDE, ewWaitUntilTerminated, ResultCode) then
  begin
    MsgBox('Не удалось запустить bootstrap установки.', mbError, MB_OK);
    Abort;
  end;
  if ResultCode <> 0 then
  begin
    MsgBox('Установка завершилась с ошибкой (код ' + IntToStr(ResultCode) + ').' + #13#10 +
      'Лог: ' + LogPath + #13#10#13#10 + ReadFileTail(LogPath, 1500), mbError, MB_OK);
    Abort;
  end;
end;

procedure InitializeUninstallWizard;
begin
  RemoveDataPage := CreateInputOptionPage(wpWelcome,
    'Удаление данных', 'Удалить пользовательские данные WORK?',
    'По умолчанию данные (проекты, пользователи, базы) сохраняются. Отметьте для полного удаления.',
    True, False);
  RemoveDataPage.Add('Сохранить данные (рекомендуется)');
  RemoveDataPage.Add('Удалить все данные');
  RemoveDataPage.SelectedValueIndex := 0;
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if CurUninstallStep = usUninstall then
  begin
    if (RemoveDataPage <> nil) and (RemoveDataPage.SelectedValueIndex = 1) then
      DelTree(ExpandConstant('{app}\data'), True, True, True);
  end;
end;
