# Even Orca

[English](README.md) | 한국어 | [日本語](README.ja.md)

**Even Realities G2** 글래스에서 [Orca](https://github.com/stablyai/orca) 에이전트 세션을 제어합니다.

원래 2ero20ne/orca-glass를 기반으로 만들었습니다.

Even Orca는 설계상 **셀프 호스팅 방식의 Windows + Tailscale 전용**입니다. 보안을 위해 cloudflared / Cloudflare Quick Tunnel, ntfy.sh, 그 밖의 모든 공개 터널, 그리고 Tailscale 이외의 LAN 연결을 의도적으로 **비활성화**했습니다. 브리지는 루프백과 내 Tailscale IP에서만 요청을 받고, 앱도 Tailscale 주소만 허용합니다. 휴대폰과 PC는 같은 tailnet에 있어야 합니다. macOS/Linux에서도 브리지는 실행될 수 있지만, 이 프로젝트는 해당 환경에서 테스트하지 않았습니다.

Even Orca는 로컬 / 셀프 호스팅 개인 용도로만 만들었으며 **Even Hub Store에는 게시되어 있지 않습니다**. G2에서 일상적으로 쓰는 권장 방법은 **Even Hub Private Testing**입니다. 내가 빌드한 `app/even-orca.ehpk`를 내 Even Hub 개발자 포털의 Private Testing에 업로드하고 내 Even 계정에 설치합니다. 빠른 로컬 테스트에는 **Even Hub 프로토타입 모드**를 사용합니다. QR 코드로 휴대폰이 Tailscale을 통해 내 PC에서 앱을 바로 불러오고, 자동으로 페어링됩니다.

## 기능

- **Orca 채팅 + 터미널 세션** — 터미널 에이전트와 Orca 채팅 세션을 한 목록에 함께 보여 주고, 내 응답을 기다리는 세션(●)과 최신 답변을 표시합니다(도구 출력과 사고 과정은 걸러냅니다). 구분선과 Antigravity의 사고·도구·상태 줄도 글래스 화면에서 제거됩니다.
- **한 번의 클릭으로 음성 답장** — 스레드를 클릭하면 녹음이 시작되고, 다시 클릭하면 끝납니다. 글래스에서 변환된 텍스트를 확인한 뒤 전송합니다. 말하는 동안에도 스레드 화면은 그대로 유지됩니다. 음성 인식은 내 PC에서 whisper.cpp로 처리합니다. 휴대폰 설정에서 **전송 전에 내용 확인**을 켜 두면, 변환된 텍스트를 한 번 더 클릭해야 전송됩니다. 빠른 답장 목록은 PC 음성(whisper)을 쓸 수 없을 때만 보여 주는 대체 기능입니다.
- **Whisper 언어 자동 감지** — 기본값은 `auto`이므로 Whisper가 지원하는 어떤 언어로든 말할 수 있습니다. **다국어** 모델(`*.en`이 아닌 모델)이 필요합니다. 언어를 고정하려면 `WHISPER_LANG` 또는 `bridge/config.json`의 `stt` 맵을 사용하세요.
- **숨기기, 삭제, 순서 지정** — 휴대폰 페이지에서는 모든 세션에 위/아래 이동과 **숨기기**가 있고, 터미널 세션에는 **삭제**(확인 후 터미널을 닫음)도 있습니다. 숨긴 세션은 하나씩 또는 한꺼번에 복원할 수 있습니다. 글래스에서는 세션을 길게 눌러 위/아래로 옮기거나, 숨기거나, 터미널을 닫을 수 있습니다. "숨기기"는 G2 목록에서만 빼는 것이며, Orca 세션은 그대로 남습니다.
- **새 세션** — 워크스페이스, 에이전트, 모델을 고른 뒤, 원하면 첫 프롬프트를 음성으로 말할 수 있습니다(없이 시작해도 됩니다). 한 번 클릭해도 음성 단계를 벗어나지 않으며, 더블클릭하면 이전 단계로 돌아갑니다. Orca가 직접 실행할 수 있는 에이전트는 `orca agent launch`로 시작되므로 Orca의 Chat | CLI 설정을 따르고, 그 밖의 에이전트는 보이는 터미널에서 실행됩니다. 지원 에이전트는 `claude`, `codex`, `antigravity` (`agy`), `gemini`, `copilot`, `cursor` (`cursor-agent`)이며, 목록은 `bridge/config.json` / `bridge/config.local.json`에서 수정할 수 있습니다. 브리지는 **내 PC에 설치된 CLI를 자동으로 감지**해서 설치된 것만 보여 줍니다. **모델은 하드코딩하지 않고 내 PC에서 실시간으로 조회하며**, 결과는 5분 동안 캐시됩니다.
- **기본 워크스페이스** — 휴대폰 페이지에서 기본 워크스페이스를 고르면, 글래스의 **+ 새 세션**이 워크스페이스 선택 단계를 건너뜁니다. **G2에서 선택**을 고르면 다시 선택 화면이 나옵니다.
- **휴대폰에서 워크스페이스 만들기** — **새 워크트리**는 Orca에 이미 등록된 git 프로젝트 안에 새 git 워크트리를 만듭니다(`orca worktree create`). **기존 폴더 추가**는 PC에 이미 있는 폴더를 절대 경로로 등록합니다(`orca repo add`). 원격 git URL을 클론하지는 않습니다. *Git 저장소* / *일반 폴더* 선택은 그 폴더가 어떤 종류인지 Orca에 알려 주기만 합니다.
- **QR 자동 페어링** — `npm run qr`(Windows에서는 `scripts\windows\qr.bat` 더블클릭)을 실행하면 필요할 때 브리지를 시작하고 QR 코드를 출력합니다. Even 앱에서 프로토타입 모드로 이 QR을 스캔하면, Even Orca가 브리지 URL과 토큰을 스스로 저장합니다. 수동 페어링(`npm run pair`)도 그대로 쓸 수 있습니다.
- **Windows에서 조용하게** — 자식 프로세스(Orca, Tailscale, whisper, 백그라운드 데몬)는 숨겨진 상태로 실행되므로 콘솔 창이 번쩍이지 않습니다.
- **UI 언어 자동 설정** — 휴대폰 페이지와 G2 메뉴가 휴대폰의 OS 언어를 따릅니다: English, 한국어, 日本語, 简体中文, Español, Français, Deutsch (그 외 언어는 English로 대체). 언어 선택기는 없습니다.

```
G2 ⇄ Even app (Even Orca) ⇄ Tailscale (tailnet only) ⇄ bridge on your PC ⇄ orca CLI
                     http://100.x.y.z:8787  and/or  https://<pc>.<tailnet>.ts.net  (tailscale serve)
```

## 최근 변경 사항

- **Private Testing을 일상 사용 설치 방법으로 문서화** — 직접 빌드한 `app/even-orca.ehpk`를 내 Even Hub Private Testing에 업로드해 Even 앱 목록에 계속 남기는 방식을 권장합니다. 빠른 로컬 테스트는 프로토타입 모드(`npm run qr`)를 그대로 사용합니다.
- **새 세션 흐름** — 워크스페이스 → 에이전트 → 모델 → (선택) 음성 첫 프롬프트 순서로 바뀌었습니다. 미리 정해진 시작 프롬프트 3개는 제거했습니다. 한 번 클릭해도 흐름을 벗어나지 않고, 더블클릭하면 이전 단계로 돌아가며, 짧은 시간 동안 들어오는 중복 클릭은 무시합니다.
- **Orca와 같은 방식으로 세션 시작** — `orca agent launch`가 Orca의 Chat | CLI 설정을 따릅니다. Orca가 직접 실행할 수 없는 에이전트는 터미널로 대체합니다.
- **스레드에서 바로 음성** — 스레드를 한 번 클릭하면 바로 음성 입력이 시작됩니다. 빠른 답장 메뉴 옵션은 제거했고, 답장 목록은 PC 음성을 쓸 수 없을 때만 보입니다.
- **휴대폰 페이지 정리** — 사용량 섹션과 G2 홈 메뉴의 *사용량*, *세션 관리* 항목을 제거했습니다. 숨기기 / 삭제 / 순서는 휴대폰 페이지에서 관리하며, G2에서는 길게 눌러서도 관리할 수 있습니다.
- **워크스페이스 관리** — 휴대폰 페이지에서 기본 워크스페이스 선택, 새 워크트리 만들기, 기존 폴더 추가를 할 수 있습니다.
- **QR 자동 페어링** — `npm run qr` / `scripts\windows\qr.bat`.
- **글래스 화면 정리와 숨겨진 프로세스** — 세션 화면에서 구분선과 Antigravity의 사고·도구·상태 줄을 제거하고, Windows에서 자식 프로세스를 숨겨서 실행합니다.

## 설정 (셀프 호스팅 — Private Testing 권장)

`app/app.json`은 **비어 있는 네트워크 허용 목록**과 함께 배포됩니다. 내 PC의 주소는 미리 알 수 없고 커밋해서도 안 되기 때문입니다. Even Hub 앱은 패키지에 등록된 호스트에만 접속할 수 있으므로, 내 클론에서 **직접 패키지를 빌드**하면서 빌드 시점에 내 Tailscale 주소를 채워 넣습니다.

1. PC와 휴대폰에 Tailscale을 설치합니다(같은 tailnet). PC에 Orca를 설치합니다. Node.js 20+가 필요합니다.
2. 이 저장소를 클론한 뒤 `npm install --prefix app`과 `npm run doctor`를 실행합니다.
3. 앱 번들을 빌드합니다: `npm run build:app` (`tsc`, `vite build`를 실행하고, 허용 목록을 git에서 제외된 `app/app.personal.json`에 기록한 뒤 `evenhub pack`을 실행해 `app/even-orca.ehpk`를 만듭니다).
4. 브리지를 시작합니다: `npm start`(포그라운드) 또는 `npm run bg:start`(숨겨진 백그라운드 프로세스).
5. **일상 사용: Even Hub Private Testing (권장).** 3단계에서 빌드한 `.ehpk`를 업로드하고 내 계정에 설치합니다:
   - https://hub.evenrealities.com 에 로그인하고 프로젝트를 연 뒤 **Builds** 탭에서 `app/even-orca.ehpk`를 업로드합니다. **Private builds** 아래에 나타납니다.
   - 휴대폰의 Even 앱에서 **Even Hub** 탭(개발자 모드)을 열고 **Me → Apps → Private builds**로 이동해 **Install**을 누릅니다.
   - 브리지를 시작하고(`npm run bg:start`) 한 번만 페어링합니다: `npm run pair`의 페어링 코드(`eho2.…`)를 Even Orca의 페어링 화면에 붙여넣습니다.
   - 일상 사용에 적합한 이유: 앱이 내 Even 계정과 앱 목록에 계속 설치되어 있습니다. Even 앱에서 다른 화면으로 옮겨도 임시 프로토타입 모드 세션처럼 닫히지 않고, 열 때마다 QR을 다시 스캔할 필요도 없습니다. Even 문서에 따르면 Private build는 백그라운드 전환을 부분적으로만 유지하므로, 휴대폰을 오래 잠근 뒤에는 휴대폰의 앱 목록에서 다시 실행해야 할 수 있습니다(QR은 필요 없습니다).
   - Private build는 내 계정에 묶이므로 사용자마다 각자 `.ehpk`를 빌드해 업로드합니다. 앱 코드를 바꾼 뒤에는 `npm run build:app`을 다시 실행하고 새 `.ehpk`를 업로드합니다(필요하면 `app/app.json`의 `version`을 올립니다). 업로드가 "package_id taken"으로 거부되면, 내가 관리하는 고유한 역도메인 형식의 package_id를 환경 변수 `EHO_PACKAGE_ID`(예: `com.<your-domain>.evenorca`) 또는 `app/app.json`의 `package_id`로 지정한 뒤 다시 빌드합니다. `app/app.personal.json`은 빌드마다 다시 생성되므로 직접 수정하지 마세요.

   **빠른 로컬 테스트: 프로토타입 모드.** `npm run qr`(Windows: `scripts\windows\qr.bat` 더블클릭)을 실행합니다. 필요하면 브리지를 시작하고, PC의 Tailscale 브리지 URL을 담은 QR 코드를 출력합니다. 휴대폰의 Even 앱 / Even Hub에서 **프로토타입 모드**를 켜고 QR 코드를 스캔하면, Tailscale을 통해 내 로컬 PC에서 Even Orca가 바로 실행되고 브리지 URL과 토큰이 자동으로 저장됩니다. 프로토타입 모드는 임시 세션이라 화면을 벗어나거나 휴대폰을 잠그면 닫히므로, 다시 QR 코드를 스캔해야 합니다.

   *수동 방법:* `app/`에서 `npx evenhub qr -u http://<your-tailscale-ip>:8787/`를 실행합니다(`tailscale serve`를 쓰면 `https://<pc>.<tailnet>.ts.net:8443/`). QR 코드를 터미널에 바로 출력하려면 `-e`를 넣지 마세요(`-e`는 외부 프로그램으로 엽니다). 이 QR은 자동 페어링되지 않으므로, `npm run pair`의 페어링 코드를 앱에 직접 붙여넣어야 합니다.

   Windows 상세 설명(Private Testing 포함): [docs/WINDOWS.md](docs/WINDOWS.md).

   *데스크톱 런처(첫 실행 후 권장):* `npm run qr`를 처음 실행하면(또는 `scripts\windows\qr.bat`을 더블클릭하면) 바탕화면에 더블클릭으로 실행하는 런처를 자동으로 만듭니다. Windows에서는 `EvenOrca-QR.bat`, macOS에서는 `EvenOrca-QR.command`입니다. 같은 이름의 파일이 이미 있으면 절대 덮어쓰지 않습니다. 그 뒤로는 바탕화면의 런처를 더블클릭하면 필요할 때 브리지를 시작하고 페어링 QR을 표시하므로, `npm start`나 `npm run pair`를 직접 실행할 필요가 없습니다(두 명령도 대안으로 계속 사용할 수 있습니다). 런처에는 프로젝트 폴더의 절대 경로가 들어 있으므로, 프로젝트 폴더를 옮기면 런처를 삭제한 뒤 `npm run qr`를 한 번 실행해 다시 만드세요. Windows에서는 바탕화면이 OneDrive로 연결되어 있을 수 있는데, 실제 바탕화면 폴더는 자동으로 감지됩니다.
6. `npm run pair`를 실행하면 Tailscale URL, 토큰, 페어링 코드(`eho2.…`)가 출력됩니다. 코드를 휴대폰의 Even Orca에 붙여넣거나, URL과 토큰을 직접 입력합니다.

토큰은 처음 실행할 때 `bridge/.token`(git에서 제외됨)에 생성됩니다. 장비별 Tailscale 주소는 실행 시점에 감지되며 커밋되지 않습니다.

그냥 둘러보고 싶다면 앱에서 **Try the demo**를 누르세요. 브리지가 필요 없습니다.

Windows 관련 세부 사항, 작업 스케줄러 자동 시작, HTTPS용 `tailscale serve`, 음성 설정: [docs/WINDOWS.md](docs/WINDOWS.md).

## PC 밖으로 나가는 것

| 위치 | 내용 |
| --- | --- |
| 내 tailnet 내부만 (Tailscale) | 휴대폰과 PC 사이의 브리지 트래픽. 브리지는 Tailscale IP + 루프백에서만 요청을 받고(`0.0.0.0`은 사용하지 않음), `100.64.0.0/10` 밖의 상대는 거부하며, 모든 API 호출에는 토큰이 필요합니다. |
| 어디에도 나가지 않음 | 음성. 오디오는 whisper.cpp로 로컬에서 텍스트로 변환됩니다(선택 사항). |

앱은 Tailscale 주소(`100.64.0.0/10` 또는 `*.ts.net`)만 브리지 URL로 허용합니다. 에이전트에 입력되는 것은 글래스에서 확인한 텍스트(또는 대체용 빠른 답장 항목)뿐입니다.

## 요구 사항

Windows 10/11 (macOS / Linux는 브리지만 가능, 테스트되지 않음); Node.js 20+; Orca (실행 중); Tailscale. 음성은 선택 사항입니다: `whisper-cli` (whisper.cpp) + 다국어 모델(`npm run get-model`로 large-v3-turbo-q5_0, 약 550 MB를 받을 수 있습니다). 이 둘이 없어도 음성 답장을 제외한 모든 기능은 동작합니다.

## 오픈 소스

Even Orca는 **MIT 라이선스**로 공개된 오픈 소스입니다. 다른 동작이나 추가 기능이 필요하다면, 저장소를 포크해서 내 작업 방식에 맞게 자유롭게 수정해 보세요.

## 라이선스

MIT — [LICENSE](LICENSE) 참고.
