// 병원 대시보드·담당의 화면 공용: 색, KTAS·진단 이름, 시간 표시
import type { HospitalRequest } from './hospital';

export const NAVY = '#1F2A44';
export const RED = '#C62828';
export const BG = '#F3F4F6';
export const SUB = '#6B7280';
export const KTAS_NAME: Record<number, string> = { 1: '소생', 2: '긴급', 3: '응급', 4: '준응급', 5: '비응급' };
// server EmergencyCategory 코드 → 화면 이름, 필요 진료 (4대 응급 상황, AI CLAUDE.md 6절)
export const CATEGORY: Record<string, { name: string; need: string | null }> = {
  CARDIAC_ARREST: { name: '심정지', need: '소생술 · 소생실' },
  SEVERE_TRAUMA: { name: '중증외상', need: '외상 수술' },
  MI: { name: '급성심근경색', need: '심혈관 중재시술' },
  STROKE: { name: '뇌졸중', need: '뇌졸중 치료 (혈전 제거)' },
  OTHER: { name: '기타', need: null },
};

export const mmss = (sec: number) =>
  Number.isFinite(sec) ? `${Math.floor(Math.max(0, sec) / 60)}:${String(Math.floor(Math.max(0, sec) % 60)).padStart(2, '0')}` : '-';
export const hhmm = (iso: string) => (Number.isFinite(Date.parse(iso)) ? new Date(iso).toTimeString().slice(0, 5) : '-');
export const ageSex = (p: HospitalRequest['patient'], long = false) =>
  [p.age != null ? `${Math.floor(p.age / 10) * 10}대` : null, p.sex === 'M' ? (long ? '남성' : '남') : p.sex === 'F' ? (long ? '여성' : '여') : null]
    .filter(Boolean)
    .join(' ');
export const title = (r: HospitalRequest) =>
  r.category && r.category !== 'OTHER' && CATEGORY[r.category] ? `${CATEGORY[r.category].name} 의심` : r.patient.chiefComplaint ?? '응급환자';
export const ktasLabel = (r: HospitalRequest) => (r.ktasLevel ? `KTAS ${r.ktasLevel} · ${KTAS_NAME[r.ktasLevel]}` : 'KTAS 미입력');
export const urgent = (r: HospitalRequest) => (r.ktasLevel ?? 9) <= 2;
// 도착 예정 시각(ms): server가 최근 GPS로 계산한 arrivalAt, 없으면 요청 시각 + 도착 예정 분, 둘 다 없으면 NaN
export const arrivalMs = (r: HospitalRequest) =>
  r.arrivalAt ? Date.parse(r.arrivalAt) : r.etaMin != null ? Date.parse(r.calledAt) + r.etaMin * 60_000 : NaN;

// 수용 확정 뒤 응급실 준비 항목 (진단별)
export const PREP: Record<string, string[]> = {
  MI: ['심장내과 당직의 호출', '심도자실(시술실) 대기 요청', '12유도 심전도 · 제세동기 준비', '소생실 병상 배정'],
  STROKE: ['신경과 당직의 호출', '뇌 CT·MRI 대기 요청', '혈전용해제 준비', '병상 배정'],
  SEVERE_TRAUMA: ['외상외과 당직의 호출', '수술실 대기 요청', '수혈 준비', '소생실 병상 배정'],
  CARDIAC_ARREST: ['소생팀 호출', '제세동기 · 기도삽관 준비', '소생실 병상 배정'],
};
export const PREP_DEFAULT = ['담당 진료과 당직의 호출', '병상 배정'];
export const prepList = (r: HospitalRequest) => (r.category && PREP[r.category]) || PREP_DEFAULT;
