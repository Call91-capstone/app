// 병원(응급실) 대시보드용 server API — 형식은 Backend TOSS.md 26절
import type { ServerCallStatus } from './api';

const BASE = process.env.EXPO_PUBLIC_API_URL ?? 'http://localhost:8080';
// shortcut: 로그인이 없어 병원·직원 ID를 환경변수로 고정 (구급대원 ID와 같은 방식), 로그인이 생기면 그 값으로
// 기본값은 시드의 병원 1(sim:1)과 그 병원 직원 1 — 도착 기록은 직원이 그 병원 소속이어야 저장된다
export const HOSPITAL_ID = process.env.EXPO_PUBLIC_HOSPITAL_ID ?? '1';
const STAFF_ID = process.env.EXPO_PUBLIC_HOSPITAL_STAFF_ID ?? '1';

export type HospitalResponse = 'ACCEPTED' | 'DOCTOR_CHECKING' | 'REJECTED';

export interface HospitalRequest {
  callId: number;
  dispatchId: number;
  status: ServerCallStatus;
  ktasLevel: number | null;
  category: 'CARDIAC_ARREST' | 'SEVERE_TRAUMA' | 'MI' | 'STROKE' | 'OTHER' | null;
  calledAt: string; // ISO
  waitUntil: string | null; // 의사 확인 회신 제한
  etaMin: number | null;
  distanceKm: number | null;
  teamName: string | null;
  paramedicName: string | null;
  patient: {
    age: number | null;
    sex: string | null;
    chiefComplaint: string | null;
    consciousness: string | null;
    vitalSigns: Record<string, any>; // server는 JSON 문자열로 줌 → getRequests에서 객체로 풂
    cprInProgress: boolean | null;
    medications: string | null;
    surgeryHistory: string | null;
    onsetAt: string | null;
  };
  spokenScript: string | null;
  acceptor: string | null;
  parallelCount: number | null;
  // TOSS 28: 최근 GPS 기준 도착 예정 시각·남은 거리, 수락 시각 (없으면 calledAt + etaMin, distanceKm로 대신)
  arrivalAt?: string | null;
  remainingKm?: number | null;
  respondedAt?: string | null;
  // TOSS 29: 오늘의 수용 기록용 (없으면 화면에 '-')
  doctorChecked?: boolean | null; // 한 번이라도 의사 확인 중을 거침
  arrivalMismatch?: boolean | null; // 도착 후 기록: 전달과 차이 있음 / 일치 / 기록 없음(null)
  policy: { mode: string; initial: number; intervalSec: number | null; step: number | null } | null;
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  // 3초 안에 답이 없으면 실패로 본다 (매달린 요청이 화면을 멈추지 않게)
  const res = await fetch(BASE + path, { ...init, signal: AbortSignal.timeout(3000) });
  if (!res.ok) throw new Error(`${init.method ?? 'GET'} ${path} → ${res.status}`);
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

const EMPTY_PATIENT: HospitalRequest['patient'] = {
  age: null, sex: null, chiefComplaint: null, consciousness: null, vitalSigns: {},
  cprInProgress: null, medications: null, surgeryHistory: null, onsetAt: null,
};

const parseVitals = (v: unknown): Record<string, any> => {
  if (v && typeof v === 'object') return v as Record<string, any>;
  try {
    return typeof v === 'string' ? JSON.parse(v) ?? {} : {};
  } catch {
    return {};
  }
};

// server 한 줄을 화면 모양으로: 음성 분석 전이면 patient가 null, vitalSigns는 JSON 문자열
const normalize = (r: any): HospitalRequest => ({
  ...r,
  patient: r.patient ? { ...EMPTY_PATIENT, ...r.patient, vitalSigns: parseVitals(r.patient.vitalSigns) } : EMPTY_PATIENT,
});

// active=false: 연락이 간 모든 요청 (오늘의 수용 기록용)
export const getRequests = async (active = true) =>
  (await call<any[]>(`/api/hospitals/${HOSPITAL_ID}/requests?active=${active}`)).map(normalize);

export const respond = (callId: number, result: HospitalResponse, acceptor: string | null) =>
  call<void>(`/api/hospitals/${HOSPITAL_ID}/calls/${callId}/response`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ result, acceptor }),
  });

// 도착 후 기록 (목업 2쪽). 기존 server API: 도착 시 KTAS는 필수, 항목별 실제 값은 actualCondition에 JSON으로
export const saveArrival = (dispatchId: number, body: { actualKtasLevel: number; actualCondition: string; mismatch: boolean; note: string }) =>
  call<void>(`/api/dispatches/${dispatchId}/arrival`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Hospital-Staff-Id': STAFF_ID },
    body: JSON.stringify(body),
  });

export type ArrivalItem = 'consciousness' | 'bloodPressure' | 'spo2';

// 의식 단계 (AVPU): 숫자가 클수록 나쁨. 도착 시 실제 값은 이 버튼 중 하나로 받는다
export const CONSCIOUSNESS = ['명료', '언어반응', '통증반응', '무반응'] as const;
const consciousnessRank = (v: string) => {
  if (/무반응|unresponsive/i.test(v)) return 3;
  if (/통증/.test(v)) return 2;
  if (/언어|목소리/.test(v)) return 1;
  if (/^명료/.test(v) && !/않|아님|저하/.test(v)) return 0;
  return null; // 모르는 표현
};

export const BAD_FORMAT = '형식 확인';

// 구급대 전달 값과 도착 시 실제 값 비교 → '일치' | '차이 있음' | '차이 있음 · 악화' | BAD_FORMAT | null(아직 안 적음)
// 악화: 의식 단계가 나빠짐, 수축기·이완기 중 하나라도 낮아짐, SpO₂가 낮아짐 (목업: 90/60 → 80/50 은 악화)
export function compareArrival(item: ArrivalItem, sent: unknown, actual: string): string | null {
  const a = actual.trim();
  if (!a) return null;
  const s = sent == null ? '' : String(sent).trim();
  if (item === 'consciousness') {
    const ra = consciousnessRank(a);
    const rs = consciousnessRank(s);
    if (ra == null) return BAD_FORMAT;
    if (rs == null) return '차이 있음'; // 전달 값이 없거나 모르는 표현: 악화 판단 못 함
    return ra === rs ? '일치' : ra > rs ? '차이 있음 · 악화' : '차이 있음';
  }
  if (item === 'bloodPressure') {
    const bp = (v: string) => {
      const m = /^(\d{2,3})\s*\/\s*(\d{2,3})$/.exec(v);
      return m ? [Number(m[1]), Number(m[2])] : null;
    };
    const ba = bp(a);
    const bs = bp(s);
    if (!ba) return BAD_FORMAT;
    if (!bs) return '차이 있음';
    if (ba[0] === bs[0] && ba[1] === bs[1]) return '일치';
    return ba[0] < bs[0] || ba[1] < bs[1] ? '차이 있음 · 악화' : '차이 있음';
  }
  const pct = (v: string) => {
    const m = /^(\d{1,3}(?:\.\d+)?)\s*%?$/.exec(v);
    const n = m ? Number(m[1]) : NaN;
    return n >= 0 && n <= 100 ? n : null;
  };
  const pa = pct(a);
  const ps = pct(s);
  if (pa == null) return BAD_FORMAT;
  if (ps == null) return '차이 있음';
  return pa === ps ? '일치' : pa < ps ? '차이 있음 · 악화' : '차이 있음';
}

export type DayResult = '수락' | '거절' | '무응답' | '취소' | '진행 중';
export const dayResult = (status: string): DayResult =>
  status === 'ACCEPTED' || status === 'SELECTED' ? '수락'
    : status === 'REJECTED' ? '거절'
    : status === 'NO_ANSWER' ? '무응답'
    : status === 'CANCELLED' ? '취소'
    : '진행 중';

const sameDay = (iso: string, day: Date) => new Date(iso).toDateString() === day.toDateString();

// 오늘의 수용 기록 (목업 4쪽): 그날 받은 요청을 화면에서 집계
// shortcut: 전체 기록을 받아 화면에서 날짜로 거름, 기록이 많아지면 server에 date 조건을 받기
export function summarizeDay(rows: HospitalRequest[], day: Date) {
  const today = rows
    .filter((r) => r.calledAt && sameDay(r.calledAt, day))
    .sort((a, b) => Date.parse(b.calledAt) - Date.parse(a.calledAt));
  const count = (k: DayResult) => today.filter((r) => dayResult(r.status) === k).length;
  // 회신 시간은 병원이 실제로 답한 건만 (무응답·취소는 빼서 평균이 흐려지지 않게)
  const replies = today
    .filter((r) => r.respondedAt && ['수락', '거절', '진행 중'].includes(dayResult(r.status)))
    .map((r) => (Date.parse(r.respondedAt!) - Date.parse(r.calledAt)) / 1000)
    .filter((sec) => Number.isFinite(sec) && sec >= 0);
  const checked = today.filter((r) => r.doctorChecked != null);
  const answered = count('수락') + count('거절') + count('무응답');
  return {
    received: today.length,
    // 수용률 분모: 결론이 난 요청 (진행 중·취소는 빼야 아직 답 안 한 건이 수용률을 깎지 않음)
    acceptRate: answered ? count('수락') / answered : null,
    accepted: count('수락'),
    rejected: count('거절'),
    noAnswer: count('무응답'),
    cancelled: count('취소'),
    inProgress: count('진행 중'),
    avgReplySec: replies.length ? replies.reduce((a, b) => a + b, 0) / replies.length : null,
    // server가 doctorChecked를 주기 전에는 모름(null)
    doctorChecked: checked.length ? checked.filter((r) => r.doctorChecked).length : null,
    recent: today.slice(0, 7),
  };
}

// 담당의 확인 링크 (목업 6~8쪽, TOSS 22·30): 간호사가 보낸 링크를 담당의가 폰으로 열어 수용 가능/불가를 누른다
export type DoctorDecision = 'ACCEPTED' | 'REJECTED';
export interface DoctorLink {
  request: HospitalRequest;
  requestedBy: string | null; // 보낸 간호사 (근무자 이름)
  requestedAt: string;
  expiresAt: string; // 회신 제한
  decided: { decision: DoctorDecision; name: string; at: string } | null; // 이미 누른 링크면 결과
}

export const getDoctorLink = async (token: string): Promise<DoctorLink> => {
  const d = await call<any>(`/api/links/${encodeURIComponent(token)}`);
  return { ...d, request: normalize(d.request) };
};

export const decideDoctorLink = (token: string, decision: DoctorDecision, name: string) =>
  call<void>(`/api/links/${encodeURIComponent(token)}/decision`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ decision, name }),
  });

export const mockDoctorLink = (): DoctorLink => ({
  request: mockRequests()[0],
  requestedBy: '응급실 간호사',
  requestedAt: new Date(Date.now() - 18_000).toISOString(),
  expiresAt: new Date(Date.now() + 102_000).toISOString(),
  decided: null,
});

// 시연용 예시 데이터 (server API가 생기기 전, 또는 server가 없을 때). 가짜 환자만.
const ago = (sec: number) => new Date(Date.now() - sec * 1000).toISOString();
const policy2 = { mode: 'PARALLEL', initial: 2, intervalSec: 60, step: 2 };
export const mockRequests = (): HospitalRequest[] => [
  {
    callId: -1, dispatchId: -1, status: 'DIALING', ktasLevel: 2, category: 'MI',
    calledAt: ago(42), waitUntil: null, etaMin: 9, distanceKm: 3.2,
    teamName: '진주 북부 3팀', paramedicName: '김민준',
    patient: {
      age: 63, sex: 'M', chiefComplaint: '가슴을 쥐어짜는 통증, 식은땀', consciousness: '명료',
      vitalSigns: { bloodPressure: '90/60', pulse: 118, respiratoryRate: 24, spo2: 91 },
      cprInProgress: false, medications: '아스피린, 고혈압약', surgeryHistory: '심장 스텐트 시술',
      onsetAt: ago(30 * 60),
    },
    spokenScript: '119 구급대 응급환자 수용 문의입니다. KTAS 2단계, 급성심근경색 의심, 60대 남성, 혈압 90에 60, 산소포화도 91. 병원 도착까지 약 9분 걸립니다.',
    acceptor: null, parallelCount: 2, policy: policy2,
  },
  {
    callId: -2, dispatchId: -2, status: 'DOCTOR_CHECKING', ktasLevel: 2, category: 'STROKE',
    calledAt: ago(30), waitUntil: new Date(Date.now() + 75_000).toISOString(), etaMin: 14, distanceKm: 6.8,
    teamName: '진주 중부 1팀', paramedicName: '이서연',
    patient: {
      age: 74, sex: 'F', chiefComplaint: '좌측 편마비, 언어장애', consciousness: '명료',
      vitalSigns: { bloodPressure: '170/95', pulse: 88, respiratoryRate: 18, spo2: 96 },
      cprInProgress: false, medications: '와파린', surgeryHistory: null, onsetAt: ago(50 * 60),
    },
    spokenScript: '119 구급대 응급환자 수용 문의입니다. KTAS 2단계, 뇌졸중 의심, 70대 여성, 좌측 편마비와 언어장애. 병원 도착까지 약 14분 걸립니다.',
    acceptor: null, parallelCount: 2, policy: policy2,
  },
  {
    callId: -3, dispatchId: -3, status: 'DIALING', ktasLevel: 3, category: null,
    calledAt: ago(130), waitUntil: null, etaMin: 11, distanceKm: 4.5,
    teamName: '진주 남부 2팀', paramedicName: '박지훈',
    patient: {
      age: 45, sex: 'M', chiefComplaint: '복통, 구토', consciousness: '명료',
      vitalSigns: { bloodPressure: '130/80', pulse: 96, respiratoryRate: 18, spo2: 98, temperature: 37.9 },
      cprInProgress: false, medications: null, surgeryHistory: null, onsetAt: null,
    },
    spokenScript: '119 구급대 응급환자 수용 문의입니다. KTAS 3단계, 40대 남성, 복통과 구토, 의식 명료. 병원 도착까지 약 11분 걸립니다.',
    acceptor: null, parallelCount: 1, policy: { mode: 'PARALLEL', initial: 2, intervalSec: 60, step: 2 },
  },
];

// 오늘의 수용 기록 예시 (목업 4쪽 표와 같은 모양, 가짜 환자만)
export const mockHistory = (): HospitalRequest[] => {
  const today = new Date();
  // 오늘 0시~지금 사이에 고르게 (언제 열어도 미래 시각이나 어제 날짜가 나오지 않게)
  const midnight = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  const at = (f: number) => new Date(midnight + (today.getTime() - midnight) * f).toISOString();
  const after = (iso: string, sec: number) => new Date(Date.parse(iso) + sec * 1000).toISOString();
  const row = (
    callId: number, time: string, ktasLevel: number, category: HospitalRequest['category'], age: number, sex: 'M' | 'F',
    chiefComplaint: string, status: ServerCallStatus, replySec: number | null, doctorChecked: boolean, arrivalMismatch: boolean | null
  ): HospitalRequest => ({
    ...mockRequests()[0],
    callId, dispatchId: callId, status, ktasLevel, category, calledAt: time,
    respondedAt: replySec == null ? null : after(time, replySec), doctorChecked, arrivalMismatch,
    patient: { ...EMPTY_PATIENT, age, sex, chiefComplaint },
  });
  return [
    row(-101, at(0.1), 2, 'SEVERE_TRAUMA', 35, 'M', '다발성 외상', 'NO_ANSWER', null, true, null),
    row(-102, at(0.25), 3, null, 74, 'F', '고열, 호흡곤란', 'SELECTED', 95, true, false),
    row(-103, at(0.4), 4, null, 24, 'M', '발목 골절 의심', 'REJECTED', 20, false, null),
    row(-104, at(0.55), 2, 'STROKE', 66, 'F', '뇌출혈 의심', 'REJECTED', 70, true, null),
    row(-105, at(0.7), 1, 'CARDIAC_ARREST', 82, 'M', '심정지', 'SELECTED', 12, false, false),
    row(-106, at(0.85), 3, null, 53, 'F', '복통', 'SELECTED', 35, false, false),
    row(-107, at(0.97), 2, 'MI', 63, 'M', '가슴 통증', 'SELECTED', 48, true, true),
  ];
};
