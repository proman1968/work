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
Filename: "{#MyAppURL}"; Description: "Открыть WORK в браузере"; Flags: postinstall shellexec nowait skipifsilent; Check: InstallOKCheck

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
  DetailsBtn: TNewButton;
  LogMemo: TNewMemo;
  DetailsCreated: Boolean;
  LastLogText: String;
  InstallOK: Boolean;

const
  PM_REMOVE = 1;
type
  TMsgPoint = record X, Y: LONG; end;
  TMsg = record
    hwnd: HWND;
    message: UINT;
    wParam: WPARAM;
    lParam: LPARAM;
    time: DWORD;
    pt: TMsgPoint;
  end;

function PeekMessage(var lpMsg: TMsg; hWnd: HWND; wMsgFilterMin, wMsgFilterMax, wRemoveMsg: UINT): LongInt;
  external 'PeekMessageA@user32.dll stdcall';
function TranslateMessage(var lpMsg: TMsg): BOOL;
  external 'TranslateMessage@user32.dll stdcall';
function DispatchMessage(var lpMsg: TMsg): LRESULT;
  external 'DispatchMessageA@user32.dll stdcall';
function SendMessage(hWnd: HWND; Msg: UINT; wParam: WPARAM; lParam: LPARAM): LRESULT;
  external 'SendMessageA@user32.dll stdcall';

// Прокачка очереди сообщений, чтобы UI оставался живым в цикле опроса прогресса.
procedure AppProcessMessage;
var
  Msg: TMsg;
begin
  while PeekMessage(Msg, 0, 0, 0, PM_REMOVE) <> 0 do
  begin
    TranslateMessage(Msg);
    DispatchMessage(Msg);
  end;
end;

function MultiByteToWideChar(CodePage: Cardinal; dwFlags: Cardinal; lpMultiByteStr: AnsiString; cbMultiByte: Integer; lpWideCharStr: String; cchWideChar: Integer): Integer;
  external 'MultiByteToWideChar@kernel32.dll stdcall';

function Utf8ToWide(const S: AnsiString): String;
var
  Len: Integer;
begin
  Result := '';
  if Length(S) = 0 then Exit;
  Len := MultiByteToWideChar(65001, 0, S, Length(S), Result, 0);
  if Len <= 0 then
  begin
    Result := String(S);
    Exit;
  end;
  SetLength(Result, Len);
  MultiByteToWideChar(65001, 0, S, Length(S), Result, Len);
end;

function GetDefaultDir(Param: String): String;
begin
  if IsAdminInstallMode then
    Result := ExpandConstant('{sd}\ODANT-WORK')
  else
    Result := ExpandConstant('{localappdata}\ODANT-WORK');
end;

// Галочка запуска на финальной странице — только при успешной установке.
function InstallOKCheck: Boolean;
begin
  Result := InstallOK;
end;

// Фактический каталог приватного рантайма для UI-текстов (текущая папка установки, не абстракция).
// DirEdit.Text, а не ExpandConstant('{app}'): в InitializeWizard константа {app} ещё не
// инициализирована и её раскрытие роняет setup на старте.
function PrivateNodeDir: String;
begin
  Result := RemoveBackslashUnlessRoot(WizardForm.DirEdit.Text) + '\bin';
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
    'Приватный рантайм ставится в ' + PrivateNodeDir + ' и не затрагивает системный Node.',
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

// Параметры установки, общие для сводки на странице готовности и запуска bootstrap:
// в режиме «По умолчанию» их выбрал разработчик, в «Расширенном» — пользователь.
function NodeSourceParam: String;
begin
  if ModePage.SelectedValueIndex <> 1 then
    Result := 'private'
  else
    case NodeSourcePage.SelectedValueIndex of
      0: Result := 'private';
      1: Result := 'system-auto';
      2: Result := 'system-path';
    end;
end;

function AutostartParam: String;
begin
  if ModePage.SelectedValueIndex <> 1 then
    Result := 'service'
  else if IsAdminInstallMode then
    case AutostartPage.SelectedValueIndex of
      0: Result := 'service';
      1: Result := 'onstart';
      2: Result := 'onlogon';
      3: Result := 'none';
    end
  else
    case AutostartPage.SelectedValueIndex of
      0: Result := 'onlogon';
      1: Result := 'none';
    end;
end;

function NodeSourceCaption: String;
begin
  if NodeSourceParam = 'private' then
    Result := 'Приватный рантайм Node.js в ' + PrivateNodeDir + ' (системный Node не затрагивается)'
  else if NodeSourceParam = 'system-auto' then
    Result := 'Системный Node из PATH'
  else
    Result := 'Указанный путь: ' + NodePathPage.Values[0];
end;

function AutostartCaption: String;
begin
  if AutostartParam = 'service' then Result := 'Служба Windows (WinSW, до входа пользователя)'
  else if AutostartParam = 'onstart' then Result := 'Задача Планировщика ONSTART (до входа)'
  else if AutostartParam = 'onlogon' then Result := 'Задача Планировщика ONLOGON (при входе)'
  else Result := 'Без автозапуска';
end;

// Сводка всех параметров установки на странице «Всё готово к установке» — в обоих
// режимах; в «По умолчанию» данный выбор сделал разработчик.
function UpdateReadyMemo(Space, NewLine, MemoUserInfoInfo, MemoDirInfo, MemoTypeInfo, MemoComponentsInfo, MemoGroupInfo, MemoTasksInfo: String): String;
var
  ModeCaption: String;
begin
  if ModePage.SelectedValueIndex = 1 then
    ModeCaption := 'Расширенный'
  else
    ModeCaption := 'По умолчанию';
  Result := MemoDirInfo + NewLine + NewLine +
    'Режим установки:' + NewLine + Space + ModeCaption + NewLine + NewLine +
    'Источник Node.js:' + NewLine + Space + NodeSourceCaption + NewLine + NewLine +
    'Автозапуск:' + NewLine + Space + AutostartCaption + NewLine + NewLine +
    'Приложение:' + NewLine + Space + 'Текущий релиз WORK из npm registry' + NewLine;
end;

// Чтение — проверенный LoadStringFromFile; sharing-конфликты с писателем гасятся
// ретраем записи на стороне bootstrap (Invoke-IOWithRetry). Вариант TFileStream
// (fmShareDenyNone) в прогоне давал пустое чтение — откатан.
function ReadFileTail(const Path: String; MaxChars: Integer): String;
var
  S: AnsiString;
begin
  Result := '';
  if LoadStringFromFile(Path, S) then
  begin
    Result := Utf8ToWide(S);
    if Length(Result) > MaxChars then
      Result := Copy(Result, Length(Result) - MaxChars + 1, MaxChars);
  end;
end;

// Значение key=value из progress.ini (построчно, чтобы total= не матчился внутри dl_total=).
function ProgValue(const Text, Key: String): String;
var
  SL: TStringList;
  I: Integer;
  L: String;
begin
  Result := '';
  SL := TStringList.Create;
  try
    SL.Text := Text;
    for I := 0 to SL.Count - 1 do
    begin
      L := SL[I];
      if Pos(Key + '=', L) = 1 then
        Result := Copy(L, Length(Key) + 2, Length(L));
    end;
  finally
    SL.Free;
  end;
end;

function StepCaption(const Key: String): String;
begin
  if Key = 'node' then Result := 'Подготовка Node.js'
  else if Key = 'winsw' then Result := 'Подготовка службы WinSW'
  else if Key = 'app' then Result := 'Загрузка приложения WORK'
  else if Key = 'npm' then Result := 'Установка зависимостей (npm)'
  else if Key = 'autostart' then Result := 'Настройка автозапуска'
  else if Key = 'start' then Result := 'Первый запуск сервера'
  else Result := 'Установка…';
end;

// Фаза шага из progress.ini: отличает скачивание от локальной обработки,
// чтобы «заминка» не выглядела как зависшая сеть.
function PhaseCaption(const Phase: String): String;
begin
  if Phase = 'connect' then Result := 'соединение с сервером'
  else if Phase = 'download' then Result := 'скачивание'
  else if Phase = 'meta' then Result := 'запрос метаданных'
  else if Phase = 'verify' then Result := 'проверка контрольной суммы'
  else if Phase = 'extract' then Result := 'распаковка'
  else if Phase = 'npm' then Result := 'npm i'
  else Result := '';
end;

procedure RefreshLogMemo;
var
  T: String;
begin
  if LogMemo = nil then Exit;
  T := ReadFileTail(ExpandConstant('{tmp}\activity.log'), 8000);
  LastLogText := T;
  LogMemo.Lines.Text := T;
  LogMemo.SelStart := Length(LogMemo.Text);
  SendMessage(LogMemo.Handle, $00B7, 0, 0);
end;

procedure DetailsBtnClick(Sender: TObject);
begin
  LogMemo.Visible := not LogMemo.Visible;
  if LogMemo.Visible then
  begin
    DetailsBtn.Caption := 'Скрыть детали';
    RefreshLogMemo;
  end
  else
    DetailsBtn.Caption := 'Детали';
end;

procedure CurPageChanged(CurPageID: Integer);
var
  P: TWinControl;
begin
  // Папку могли изменить на wpSelectDir — освежаем путь в описании источника Node.
  if CurPageID = NodeSourcePage.ID then
    NodeSourcePage.Description := 'Приватный рантайм ставится в ' + PrivateNodeDir + ' и не затрагивает системный Node.';
  if (CurPageID = wpInstalling) and not DetailsCreated then
  begin
    P := WizardForm.ProgressGauge.Parent;
    DetailsBtn := TNewButton.Create(WizardForm);
    DetailsBtn.Parent := P;
    DetailsBtn.Left := WizardForm.ProgressGauge.Left;
    DetailsBtn.Top := WizardForm.ProgressGauge.Top + WizardForm.ProgressGauge.Height + 8;
    DetailsBtn.Width := 140;
    DetailsBtn.Height := 24;
    DetailsBtn.Caption := 'Детали';
    DetailsBtn.OnClick := @DetailsBtnClick;

    LogMemo := TNewMemo.Create(WizardForm);
    LogMemo.Parent := P;
    LogMemo.Left := WizardForm.ProgressGauge.Left;
    LogMemo.Top := DetailsBtn.Top + DetailsBtn.Height + 6;
    LogMemo.Width := WizardForm.ProgressGauge.Width;
    LogMemo.Height := P.ClientHeight - LogMemo.Top - 8;
    if LogMemo.Height < 60 then LogMemo.Height := 60;
    LogMemo.ScrollBars := ssVertical;
    LogMemo.ReadOnly := True;
    LogMemo.WordWrap := False;
    LogMemo.Font.Name := 'Consolas';
    LogMemo.Font.Size := 8;
    LogMemo.Visible := (ModePage.SelectedValueIndex = 1);
    if LogMemo.Visible then
    begin
      DetailsBtn.Caption := 'Скрыть детали';
      RefreshLogMemo;
    end;
    WizardForm.FilenameLabel.Visible := False;
    DetailsCreated := True;
  end;
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  Params, ModeStr, NodeSourceStr, AutostartStr, ScriptPath, LogPath, ProgressPath: String;
  ResultCode, Percent, FinalCode, NoProgress, Recv, Tot: Integer;
  A: AnsiString;
  PText, Key, Status, Caption, LogTail, Phase: String;
  Done: Boolean;
begin
  if CurStep <> ssPostInstall then
    Exit;

  if ModePage.SelectedValueIndex = 1 then ModeStr := 'extended' else ModeStr := 'default';

  NodeSourceStr := NodeSourceParam;
  AutostartStr := AutostartParam;

  ScriptPath := ExpandConstant('{tmp}\bootstrap.ps1');
  LogPath := ExpandConstant('{tmp}\bootstrap.log');
  ProgressPath := ExpandConstant('{tmp}\progress.ini');
  Params := '-NoProfile -ExecutionPolicy Bypass -File "' + ScriptPath + '"' +
    ' -InstallRoot "' + ExpandConstant('{app}') + '"' +
    ' -TmpDir "' + ExpandConstant('{tmp}') + '"' +
    ' -Mode ' + ModeStr +
    ' -NodeSource ' + NodeSourceStr +
    ' -AutostartType ' + AutostartStr;
  if NodeSourceStr = 'system-path' then
    Params := Params + ' -SystemNodePath "' + NodePathPage.Values[0] + '"';

  Log('[WORK] bootstrap: ' + Params);
  DeleteFile(LogPath);
  DeleteFile(ProgressPath);
  WizardForm.ProgressGauge.Position := 0;
  WizardForm.StatusLabel.Caption := 'Подготовка…';
  // chcp 65001: даже ранние ошибки (до установки OutputEncoding в скрипте) пишутся в UTF-8,
  // иначе хвост лога в окне ошибки — кракозябры OEM-кодировки.
  if not Exec('cmd.exe', '/c chcp 65001 >nul & powershell.exe ' + Params + ' > "' + LogPath + '" 2>&1', '', SW_HIDE, ewNoWait, ResultCode) then
  begin
    MsgBox('Не удалось запустить bootstrap установки.', mbError, MB_OK);
    Abort;
  end;

  // Опрос прогресса с прокачкой сообщений: живой бар, подпись шага, лог в «Детали».
  FinalCode := 0;
  Done := False;
  NoProgress := 0;
  repeat
    AppProcessMessage;
    Sleep(150);
    if LoadStringFromFile(ProgressPath, A) then
    begin
      NoProgress := 0;
      PText := String(A);
      Percent := StrToIntDef(ProgValue(PText, 'percent'), 0);
      Key := ProgValue(PText, 'key');
      Status := ProgValue(PText, 'status');
      WizardForm.ProgressGauge.Position := Percent;
      Caption := StepCaption(Key);
      Phase := ProgValue(PText, 'phase');
      if PhaseCaption(Phase) <> '' then
        Caption := Caption + ' — ' + PhaseCaption(Phase);
      Recv := StrToIntDef(ProgValue(PText, 'dl_received'), 0);
      Tot := StrToIntDef(ProgValue(PText, 'dl_total'), 0);
      if (Phase = 'download') and (Tot > 0) and (Recv < Tot) then
        Caption := Caption + Format(' %.1f / %.1f МБ (%d%%)', [Recv / 1048576.0, Tot / 1048576.0, Round(Recv * 100.0 / Tot)]);
      WizardForm.StatusLabel.Caption := Caption;

      if (LogMemo <> nil) and LogMemo.Visible then
      begin
        LogTail := ReadFileTail(ExpandConstant('{tmp}\activity.log'), 8000);
        if LogTail <> LastLogText then
        begin
          LastLogText := LogTail;
          LogMemo.Lines.Text := LogTail;
          LogMemo.SelStart := Length(LogMemo.Text);
          SendMessage(LogMemo.Handle, $00B7, 0, 0); // EM_SCROLLCARET — прокрутка к концу
        end;
      end;

      if Status = 'done' then
      begin
        Done := True;
        FinalCode := StrToIntDef(ProgValue(PText, 'exitCode'), 0);
      end
      else if Status = 'error' then
      begin
        Done := True;
        FinalCode := StrToIntDef(ProgValue(PText, 'exitCode'), 1);
        if FinalCode = 0 then FinalCode := 1;
      end;
    end
    else
    begin
      Inc(NoProgress);
      if NoProgress > 200 then // ~30 с без файла прогресса — сбой старта bootstrap
      begin
        Done := True;
        FinalCode := -1;
      end;
    end;
  until Done;

  WizardForm.ProgressGauge.Position := 100;
  InstallOK := (FinalCode = 0);
  if FinalCode <> 0 then
  begin
    MsgBox('Установка завершилась с ошибкой (код ' + IntToStr(FinalCode) + ').' + #13#10 +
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
