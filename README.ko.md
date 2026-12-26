# Even Orca

[English](README.md) | 한국어 | [日本語](README.ja.md)

**Even Realities G2** 글래스에서 [Orca](https://github.com/stablyai/orca) 에이전트 세션을 제어합니다.

원래 2ero20ne/orca-glass를 기반으로 만들었습니다.

Even Orca는 설계상 **셀프 호스팅 방식의 Windows + Tailscale 전용**입니다. 보안을 위해 cloudflared / Cloudflare Quick Tunnel, ntfy.sh, 그 밖의 모든 공개 터널, 그리고 Tailscale 이외의 LAN 연결을 의도적으로 **비활성화**했습니다. 브리지는 루프백과 내 Tailscale IP에서만 요청을 받고, 앱도 Tailscale 주소만 허용합니다. 휴대폰과 PC는 같은 tailnet에 있어야 합니다. macOS/Linux에서도 브리지는 실행될 수 있지만, 이 프로젝트는 해당 환경에서 테스트하지 않았습니다.

Even Orca는 로컬 / 셀프 호스팅 개인 용도로만 만들었으며 **Even Hub Store에는 게시되어 있지 않습니다**. G2에서 실행하는 기본 권장 방법은 **Even Hub 프로토타입 모드**입니다. QR 코드로 휴대폰이 Tailscale을 통해 내 PC에서 앱을 바로 불러옵니다.

## 기능

- **Orca 채팅 + 터미널 세션** — 터미널 에이전트와 Orca 채팅 세션을 한 목록에 함께 보여 주고, 내 응답을 기다리는 세션(●)과 최신 답변을 표시합니다(도구 출력과 사고 과정은 걸러냅니다).
- **답장** — 원탭 템플릿 또는 **1클릭 인라인 푸시투토크 음성 답장**: 클릭하면 녹음 시작, 다시 클릭하면 종료되고, 글래스에서 변환된 텍스트를 확인한 뒤 전송합니다. 말하는 동안에도 스레드 화면은 지워지지 않습니다. 음성 인식은 내 PC에서 whisper.cpp로 처리합니다.
- **Whisper 언어 자동 감지** — 기본값은 `auto`이므로 Whisper가 지원하는 어떤 언어로든 말할 수 있습니다. **다국어** 모델(`*.en`이 아닌 모델)이 필요합니다. 언어를 고정하려면 `WHISPER_LANG` 또는 `bridge/config.json`의 `stt` 맵을 사용하세요.
- **세션 숨기기 / 복원 및 순서 지정** — 글래스에서 세션을 길게 누르거나 **⚙ 세션 관리**를 엽니다(위/아래 이동, G2에서 숨기기, 숨긴 세션 복원, 터미널 닫기). 휴대폰 설정 페이지에도 같은 순서 목록과 복원 기능이 있는 숨김 목록이 있습니다. "숨기기"는 G2 목록에서만 제거하며, Orca 세션은 그대로 유지됩니다.
- **새 세션** — 워크스페이스, 에이전트, 모델, 첫 프롬프트를 선택합니다. 지원 에이전트: `claude`, `codex`, `antigravity` (`agy`), `gemini`, `copilot`, `cursor` (`cursor-agent`). 목록은 `bridge/config.json` / `bridge/config.local.json`에서 수정할 수 있습니다. 브리지는 **내 PC에 설치된 CLI를 자동으로 감지**(PATH와 일반적인 사용자별 설치 폴더를 확인하며, VS Code의 `copilot-shim` 같은 런처 스텁은 무시)하여 설치된 것만 보여 줍니다. **모델은 하드코딩하지 않고 내 PC에서 실시간으로 조회합니다**: 브리지가 `orca agent models`(claude, codex, antigravity 등)를 호출하고, 안 되면 CLI 자체의 목록 명령(`agy models`)으로 대체합니다. 모델 목록을 제공하지 않는 CLI이거나 조회가 실패하거나 시간 초과되면 `default`만 표시됩니다. 결과는 5분 동안 캐시되며 백그라운드에서 갱신됩니다(브리지 시작 시, 그리고 + 새 세션을 열 때). 따라서 설정을 바꾸지 않아도 새 모델이 나타나고, 느린 CLI 때문에 G2가 기다리는 일도 없습니다.
- **사용량 조회** — Even Orca가 사용을 제한하는 것이 아니라, Orca(`orca account list`)가 제공하는 각 AI 구독(예: Claude Code, Codex)의 5시간·주간 잔여 한도를 글래스에서 바로 확인할 수 있습니다.
- **자동 UI 언어** — 휴대폰 페이지와 G2 메뉴가 휴대폰의 OS 언어를 따릅니다: English, 한국어, 日本語, 简体中文, Español, Français, Deutsch (그 외 언어는 English로 대체). 언어 선택기는 없으며, 답장 템플릿과 프롬프트도 언어에 따라 바뀝니다.

```
G2 ⇄ Even app (Even Orca) ⇄ Tailscale (tailnet only) ⇄ bridge on your PC ⇄ orca CLI
                     http://100.x.y.z:8787  and/or  https://<pc>.<tailnet>.ts.net  (tailscale serve)
```

## 설정 (셀프 호스팅 — Even Hub 프로토타입 모드)

`app/app.json`은 **비어 있는 네트워크 허용 목록**과 함께 배포됩니다. 내 PC의 주소는 미리 알 수 없고 커밋해서도 안 되기 때문입니다. Even Hub 앱은 패키지에 등록된 호스트에만 접속할 수 있으므로, 내 클론에서 **직접 패키지를 빌드**하면서 빌드 시점에 내 Tailscale 주소를 채워 넣습니다.

1. PC와 휴대폰에 Tailscale을 설치합니다(같은 tailnet). PC에 Orca를 설치합니다. Node.js 20+가 필요합니다.
2. 이 저장소를 클론한 뒤 `npm install --prefix app`과 `npm run doctor`를 실행합니다.
3. 앱 번들을 빌드합니다: `npm run build:app` (`tsc`, `vite build`를 실행하고, 허용 목록을 git에서 제외된 `app/app.personal.json`에 기록한 뒤 `evenhub pack`을 실행해 `app/even-orca.ehpk`를 만듭니다).
4. 브리지를 시작합니다: `npm start`(포그라운드) 또는 `npm run bg:start`(숨겨진 백그라운드 프로세스).
5. **프로토타입 모드로 실행(기본).** `app/`에서 내 PC의 Tailscale 브리지 URL을 가리키는 QR 코드를 생성합니다:

   ```
   npx evenhub qr -u http://<your-tailscale-ip>:8787/
   ```

   `tailscale serve`를 사용한다면:

   ```
   npx evenhub qr -u https://<pc>.<tailnet>.ts.net:8443/
   ```

   QR 코드를 터미널에 바로 출력하려면 `-e`를 넣지 마세요(`-e`는 외부 프로그램으로 엽니다). 휴대폰의 Even 앱 / Even Hub에서 **프로토타입 모드**를 켜고 QR 코드를 스캔하면, Tailscale을 통해 내 로컬 PC에서 Even Orca가 바로 실행됩니다.

   *선택적 대안:* 직접 빌드한 `app/even-orca.ehpk`를 Even Hub 개발자 방식으로 사이드로드할 수도 있습니다. 로컬 환경의 기본 방식은 프로토타입 모드입니다. 자세한 내용: [docs/WINDOWS.md](docs/WINDOWS.md).
6. `npm run pair`를 실행하면 Tailscale URL, 토큰, 페어링 코드(`eho2.…`)가 출력됩니다. 코드를 휴대폰의 Even Orca에 붙여넣거나, URL과 토큰을 직접 입력합니다.

토큰은 처음 실행할 때 `bridge/.token`(git에서 제외됨)에 생성됩니다. 장비별 Tailscale 주소는 실행 시점에 감지되며 커밋되지 않습니다.

그냥 둘러보고 싶다면 앱에서 **Try the demo**를 누르세요. 브리지가 필요 없습니다.

Windows 관련 세부 사항, 작업 스케줄러 자동 시작, HTTPS용 `tailscale serve`, 음성 설정: [docs/WINDOWS.md](docs/WINDOWS.md).

## PC 밖으로 나가는 것

| 위치 | 내용 |
| --- | --- |
| 내 tailnet 내부만 (Tailscale) | 휴대폰과 PC 사이의 브리지 트래픽. 브리지는 Tailscale IP + 루프백에서만 요청을 받고(`0.0.0.0`은 사용하지 않음), `100.64.0.0/10` 밖의 상대는 거부하며, 모든 API 호출에는 토큰이 필요합니다. |
| 어디에도 나가지 않음 | 음성. 오디오는 whisper.cpp로 로컬에서 텍스트로 변환됩니다(선택 사항). |

앱은 Tailscale 주소(`100.64.0.0/10` 또는 `*.ts.net`)만 브리지 URL로 허용합니다. 에이전트에 입력되는 것은 정해진 템플릿과 글래스에서 확인한 텍스트뿐입니다.

## 요구 사항

Windows 10/11 (macOS / Linux는 브리지만 가능, 테스트되지 않음); Node.js 20+; Orca (실행 중); Tailscale. 음성은 선택 사항입니다: `whisper-cli` (whisper.cpp) + 다국어 모델(`npm run get-model`로 large-v3-turbo-q5_0, 약 550 MB를 받을 수 있습니다). 이 둘이 없어도 음성 답장을 제외한 모든 기능은 동작합니다.

## 라이선스

MIT — [LICENSE](LICENSE) 참고.
