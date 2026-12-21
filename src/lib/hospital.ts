// 병원(응급실) 대시보드용 server API — 형식은 Backend TOSS.md 26절
import type { ServerCallStatus } from './api';

const BASE = process.env.EXPO_PUBLIC_API_URL ?? 'http://localhost:8080';
// shortcut: 로그인이 없어 병원 ID를 환경변수로 고정 (구급대원 ID와 같은 방식), 로그인이 생기면 그 값으로
export const HOSPITAL_ID = process.env.EXPO_PUBLIC_HOSPITAL_ID ?? '2';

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
export const getRequests = async () =>
  (await call<any[]>(`/api/hospitals/${HOSPITAL_ID}/requests?active=true`)).map(
    (r): HospitalRequest => ({
      ...r,
      patient: r.patient ? { ...EMPTY_PATIENT, ...r.patient, vitalSigns: parseVitals(r.patient.vitalSigns) } : EMPTY_PATIENT,
    })
  );

export const respond = (callId: number, result: HospitalResponse, acceptor: string | null) =>
  call<void>(`/api/hospitals/${HOSPITAL_ID}/calls/${callId}/response`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ result, acceptor }),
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
