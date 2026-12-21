# app — 구급대원용 화면 (Call91)

구급대원이 환자 상태를 **말로** 입력하면, AI가 여러 병원에 동시에 전화해 수용 여부를 묻고, 그 결과를 이 앱에 보여 준다.
방향: **"전화는 AI가, 판단은 사람이, 기록은 시스템이"** — 중증도(KTAS)는 대원이 고르고, 위험도 색은 정해진 점수표(NEWS2)로 앱이 계산한다.

```
app (Expo) ↔ server (Spring, 8080) ↔ AI (Python, 8000) ↔ 병원(팀원 폰)
```
앱은 **server만** 부른다. AI·전화는 server가 맡는다.

## 화면 흐름 (`src/app/index.tsx`)

| 단계 | 화면 | 하는 일 |
|---|---|---|
| 1/4 AI 음성 호출 | 누르고 말하기 → 확인 카드 | 녹음을 server로 보내 AI가 항목을 뽑음. 확인 카드에서 **KTAS 1~5 버튼 선택(필수)**, NEWS2 위험도·활력징후 칸 확인, 산소 투여는 칸을 눌러 선택, "더 말해 주면 좋은 것"·들은 말 확인. **밀어서 호출** (KTAS를 안 고르면 막힘) |
| 2/4 병원 호출 | 병원별 상태 | 발신 중 / 수락 확인 중 / 의사 확인 중 / 수락 / 거절 / 무응답, 경과 시간. 전체 취소 |
| 3/4 병원 선택 | 수락한 병원 순위 | 가까운 순. **수락자(성함·직책, 음성 인식 그대로)**를 초록 상자로 표시. 길게 눌러 선택 → 직통 연결 |
| 4/4 이송 | 경로·직통 통화 | 선택한 병원, 수락자, 이송 종료 |

## 병원(응급실) 대시보드 — PC 웹 (`src/app/hospital.tsx`)

목업 "콜나인원 병원 대시보드" 1쪽: 요청 목록(위급한 순) · 환자 상세 · AI 음성 브리핑 · 수락 / 의사 확인 후 회신 / 거절.
```bash
EXPO_PUBLIC_API_URL=http://localhost:8080 EXPO_PUBLIC_HOSPITAL_ID=2 EXPO_PUBLIC_HOSPITAL_NAME="○○병원 응급의료센터" npx expo start --web
```
브라우저에서 `http://localhost:8081/hospital`. 구급대가 이 병원을 고르면(수용 확정) **수용 확정 화면 →**으로 목업 2쪽(도착까지 남은 시간, 도착 전 준비, 도착 후 기록 비교·저장)을 연다. 담당의 폰 화면은 `/doctor?t=링크토큰` (목업 6~8쪽: 환자 요약 → 성함 입력 → 수용 가능/불가, 토큰 없이 열면 시연용 예시, Backend API는 TOSS 30). 헤더 **오늘 기록**은 목업 4쪽(받은 요청·수용률·평균 회신 시간·결과 막대·최근 7건, 수용률 분모는 수락+거절+무응답). 도착 기록은 출동마다 한 번, 직원 ID는 `EXPO_PUBLIC_HOSPITAL_STAFF_ID`(기본 1, 그 병원 소속이어야 저장됨). server에 병원 API(Backend TOSS 26절)가 없으면 **시연용 예시 데이터**(주황 표시)로 뜨고, 실제 데이터를 받은 뒤 끊기면 예시로 바꾸지 않고 "연결 끊김"을 띄운다.

## 폴더

```
src/
├── app/
│   ├── index.tsx        # 1/4 ~ 4/4 전체 흐름 (호출 화면)
│   ├── explore.tsx      # 두 번째 탭
│   └── _layout.tsx
├── lib/
│   ├── api.ts           # server 호출 (아래 표)
│   ├── news2.ts         # NEWS2 점수 계산 (영국 왕립내과학회 2017, 성인 Scale 1)
│   └── news2.check.ts   # NEWS2 경계값 자가 확인
├── components/ constants/ hooks/   # 테마·탭·공용 컴포넌트
```

## 실행

```bash
npm install
```
폰과 맥이 **같은 와이파이**여야 한다. server 주소는 맥의 현재 IP (`ipconfig getifaddr en0`):
```bash
EXPO_PUBLIC_API_URL=http://<맥 IP>:8080 npx expo start --lan -c
```
- 반드시 `app` 폴더 안에서 실행 (다른 폴더에서 켜면 `Cannot resolve entry file` 오류).
- 와이파이·핫스팟을 바꾸면 맥 IP가 바뀐다 → 새 주소로 다시 켠다. 시연 중에는 네트워크를 바꾸지 않는다.
- `EXPO_PUBLIC_PARAMEDIC_ID` (기본 1): 로그인 대신 쓰는 구급대원 번호.

확인:
```bash
npx tsc --noEmit
```
```bash
npx tsc src/lib/news2.ts src/lib/news2.check.ts --ignoreConfig --outDir /tmp/news2 --module commonjs --target es2020 && node /tmp/news2/news2.check.js
```

## server API (`src/lib/api.ts`)

| 함수 | 메서드·경로 | 설명 |
|---|---|---|
| `createDispatch` | `GET /api/me`, `POST /api/dispatches` | 출동 생성 (현재 위치) |
| `uploadVoice` | `POST /api/dispatches/{id}/voice` | 녹음 → AI 추출 결과 (`ktasLevel`은 대원이 말했을 때만, 아니면 null) |
| `confirmPatient` | `PUT /api/dispatches/{id}/patient` | 확인한 항목 + **대원이 고른 KTAS** + 활력징후(호흡수·체온·산소 투여 포함) |
| `startCalls` | `POST /api/dispatches/{id}/calls/start` | 병원 호출 시작 |
| `getCalls` | `GET /api/dispatches/{id}/calls` | 병원별 상태, `acceptor`(수락자) |
| `cancelAllCalls` | `DELETE /api/dispatches/{id}/calls` | 전체 취소 |
| `selectHospital` | `POST /api/dispatches/{id}/select` | 병원 선택 |
| `closeDispatch` | `POST /api/dispatches/{id}/close` | 이송 종료 |

## 위험도 (NEWS2)

| 항목 | 3 | 2 | 1 | 0 | 1 | 2 | 3 |
|---|---|---|---|---|---|---|---|
| 호흡 (회/분) | ≤8 | | 9–11 | 12–20 | | 21–24 | ≥25 |
| SpO₂ (%) | ≤91 | 92–93 | 94–95 | ≥96 | | | |
| 산소 투여 | | 예 | | 아니요 | | | |
| 수축기 혈압 | ≤90 | 91–100 | 101–110 | 111–219 | | | ≥220 |
| 맥박 | ≤40 | | 41–50 | 51–90 | 91–110 | 111–130 | ≥131 |
| 의식 | | | | 명료 | | | 그 밖 |
| 체온 (°C) | ≤35.0 | | 35.1–36.0 | 36.1–38.0 | 38.1–39.0 | ≥39.1 | |

- 합계 7점 이상 **높음(빨강)**, 5–6 **중간(주황)**, 한 항목이라도 3점이면 **낮음-중간(노랑)**, 그 밖 **낮음(초록)**.
- 총점은 7개 항목이 다 있을 때만. 빠지면 "최소 N점"과 "미측정: …"으로 표시.
- 점수 숫자는 팀이 RCP 원문 차트와 눈으로 한 번 대조할 것.

## 아직 없는 것

- 이송 중 활력징후 다시 말하기 → 시간별 그래프 (server API `POST /api/dispatches/{id}/vitals/voice`, `GET …/vitals` 준비됨)
- 이송 중 GPS 위치 보내기 (server `PUT /api/dispatches/{id}/location` 준비됨, 최근 5분 위치로 도착 시간을 다시 계산)
- 판단 기록 화면, 문자 링크 수락 화면 (server 작업 뒤)
