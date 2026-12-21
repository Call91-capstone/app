// 병원(응급실) 수신 대시보드 — 목업 "콜나인원 병원 대시보드" 1쪽. PC 웹용 (npx expo start --web → /hospital)
import { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { getRequests, HospitalRequest, HospitalResponse, mockRequests, respond } from '@/lib/hospital';
import { news2 } from '@/lib/news2';

const NAVY = '#1F2A44';
const RED = '#C62828';
const BG = '#F3F4F6';
const SUB = '#6B7280';
const KTAS_NAME: Record<number, string> = { 1: '소생', 2: '긴급', 3: '응급', 4: '준응급', 5: '비응급' };
// server EmergencyCategory 코드 → 화면 이름, 필요 진료 (4대 응급 상황, AI CLAUDE.md 6절)
const CATEGORY: Record<string, { name: string; need: string | null }> = {
  CARDIAC_ARREST: { name: '심정지', need: '소생술 · 소생실' },
  SEVERE_TRAUMA: { name: '중증외상', need: '외상 수술' },
  MI: { name: '급성심근경색', need: '심혈관 중재시술' },
  STROKE: { name: '뇌졸중', need: '뇌졸중 치료 (혈전 제거)' },
  OTHER: { name: '기타', need: null },
};
const DONE = new Set(['ACCEPTED', 'SELECTED']);
const HOSPITAL_NAME = process.env.EXPO_PUBLIC_HOSPITAL_NAME ?? '응급의료센터';

const mmss = (sec: number) =>
  Number.isFinite(sec) ? `${Math.floor(Math.max(0, sec) / 60)}:${String(Math.floor(Math.max(0, sec) % 60)).padStart(2, '0')}` : '-';
const hhmm = (iso: string) => (Number.isFinite(Date.parse(iso)) ? new Date(iso).toTimeString().slice(0, 5) : '-');
const ageSex = (p: HospitalRequest['patient'], long = false) =>
  [p.age != null ? `${Math.floor(p.age / 10) * 10}대` : null, p.sex === 'M' ? (long ? '남성' : '남') : p.sex === 'F' ? (long ? '여성' : '여') : null]
    .filter(Boolean)
    .join(' ');
const title = (r: HospitalRequest) =>
  r.category && r.category !== 'OTHER' && CATEGORY[r.category] ? `${CATEGORY[r.category].name} 의심` : r.patient.chiefComplaint ?? '응급환자';
const ktasLabel = (r: HospitalRequest) => (r.ktasLevel ? `KTAS ${r.ktasLevel} · ${KTAS_NAME[r.ktasLevel]}` : 'KTAS 미입력');
const urgent = (r: HospitalRequest) => (r.ktasLevel ?? 9) <= 2;

function statusText(r: HospitalRequest, now: number) {
  if (DONE.has(r.status)) return '수락함';
  if (r.status === 'REJECTED') return '거절함';
  if (r.status === 'DOCTOR_CHECKING')
    return `의사 확인 중 · 회신 ${r.waitUntil ? mmss((Date.parse(r.waitUntil) - now) / 1000) : '-'}`;
  return `응답 대기 ${mmss((now - Date.parse(r.calledAt)) / 1000)}`;
}

export default function HospitalDashboard() {
  const [rows, setRows] = useState<HospitalRequest[]>([]);
  // live: server 연결됨, mock: server에 병원 API가 없어 예시 데이터, lost: 실제 데이터를 받은 뒤 연결이 끊김
  const [conn, setConn] = useState<'live' | 'mock' | 'lost'>('live');
  const connRef = useRef<'none' | 'live' | 'mock'>('none');
  const isMock = conn === 'mock';
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [now, setNow] = useState(Date.now());
  const [staff, setStaff] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // server 진행 목록은 거절한 요청을 빼므로, 방금 내가 답한 요청이 사라지면 그 결과를 보여 준다
  const [lastAnswer, setLastAnswer] = useState<{ callId: number; result: HospitalResponse } | null>(null);
  const loading = useRef(false);

  const load = useCallback(async () => {
    if (loading.current) return; // 앞 요청이 늦게 와서 새 상태를 덮어쓰지 않게 한 번에 하나만
    loading.current = true;
    try {
      const data = await getRequests();
      connRef.current = 'live';
      setConn('live');
      setRows(data);
    } catch {
      // 실제 데이터를 한 번이라도 받았으면 예시로 바꾸지 않는다 (실제·가짜 환자가 섞이지 않게)
      if (connRef.current === 'live') setConn('lost');
      else if (connRef.current === 'none') {
        // server에 병원 API가 아직 없거나 꺼져 있으면 예시 데이터로 (화면에 "시연용 예시 데이터" 표시)
        connRef.current = 'mock';
        setConn('mock');
        setRows(mockRequests());
      }
    } finally {
      loading.current = false;
    }
  }, []);

  useEffect(() => {
    load();
    // shortcut: 3초마다 다시 읽기, server가 /topic/hospitals/{id} WebSocket을 주면 그걸로 (TOSS 26-3)
    const poll = setInterval(load, 3000);
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      clearInterval(poll);
      clearInterval(tick);
    };
  }, [load]);

  // 위급한 순: KTAS 낮은 순 → 먼저 온 순 (server도 같은 순서로 주지만 예시 데이터를 위해 한 번 더)
  const sorted = [...rows].sort((a, b) => (a.ktasLevel ?? 9) - (b.ktasLevel ?? 9) || Date.parse(a.calledAt) - Date.parse(b.calledAt));
  // 보던 요청이 목록에서 빠지면 다른 환자로 바꾸지 않는다 (엉뚱한 환자에게 수락이 가지 않게)
  const sel = selectedId == null ? sorted[0] : sorted.find((r) => r.callId === selectedId);
  const canAnswer = !busy && conn !== 'lost';
  const waiting = rows.filter((r) => !DONE.has(r.status) && r.status !== 'REJECTED').length;

  const answer = async (result: HospitalResponse) => {
    if (!sel || !canAnswer) return;
    setError(null);
    const acceptor = staff.trim() || null;
    if (isMock) {
      const waitUntil = result === 'DOCTOR_CHECKING' ? new Date(Date.now() + 120_000).toISOString() : sel.waitUntil;
      setRows((rs) => rs.map((r) => (r.callId === sel.callId ? { ...r, status: result, waitUntil, acceptor } : r)));
      return;
    }
    setBusy(true);
    try {
      await respond(sel.callId, result, acceptor);
      setLastAnswer({ callId: sel.callId, result });
    } catch (e) {
      setError(`응답을 보내지 못했어요. 다시 눌러 주세요. (${(e as Error).message})`);
      return;
    } finally {
      setBusy(false);
    }
    load(); // 보낸 뒤 목록 갱신 (실패해도 3초 뒤 다시 읽음)
  };

  return (
    <View style={s.page}>
      <View style={s.header}>
        <View style={s.row}>
          <Text style={s.logo}>119</Text>
          <View>
            <Text style={s.headerTitle}>콜나인원 · 응급실 수신</Text>
            <Text style={s.headerSub}>{HOSPITAL_NAME}</Text>
          </View>
        </View>
        <View style={[s.row, { gap: 8 }]}>
          <View style={[s.pill, s.row]}>
            <Text style={s.pillText}>근무자 </Text>
            <TextInput
              value={staff}
              onChangeText={setStaff}
              placeholder="[간호사 이름]"
              placeholderTextColor="#9CA3AF"
              accessibilityLabel="근무자 이름 (수락자로 기록)"
              style={s.staffInput}
            />
          </View>
          {waiting > 0 && <Text style={[s.pill, s.pillRed]}>새 요청 {waiting}건</Text>}
          <Text style={[s.pill, s.pillText, conn === 'lost' && { backgroundColor: RED }, isMock && { backgroundColor: '#B45309' }]}>
            {{ live: '● 실시간 연결', mock: '○ 시연용 예시 데이터', lost: '연결 끊김 · 다시 연결 중' }[conn]}
          </Text>
          <Text style={[s.pill, s.pillWhite]} accessibilityState={{ disabled: true }}>오늘 기록</Text>
        </View>
      </View>

      {sorted.length === 0 ? (
        <Text style={s.empty}>지금 들어온 수용 요청이 없어요.</Text>
      ) : (
        <ScrollView contentContainerStyle={s.body}>
          {/* 왼쪽: 요청 목록 */}
          <View style={s.left}>
            <Text style={s.sectionTitle}>수용 요청 · 위급한 순</Text>
            {sorted.map((r) => {
              const on = r.callId === sel?.callId;
              return (
                <Pressable
                  key={r.callId}
                  onPress={() => setSelectedId(r.callId)}
                  accessibilityRole="button"
                  accessibilityState={{ selected: on }}
                  style={[s.card, s.listCard, on && { borderColor: RED, borderWidth: 2 }]}>
                  <View style={[s.row, { justifyContent: 'space-between' }]}>
                    <Text
                      style={[
                        s.badge,
                        urgent(r)
                          ? on ? s.badgeRed : s.badgeRedOutline
                          : s.badgeGrey,
                      ]}>
                      {ktasLabel(r)}
                    </Text>
                    <Text style={[s.small, { color: r.status === 'DIALING' && urgent(r) ? RED : SUB, fontWeight: '600' }]}>
                      {statusText(r, now)}
                    </Text>
                  </View>
                  <Text style={s.listTitle}>{title(r)}</Text>
                  <Text style={s.listLine}>{[ageSex(r.patient), r.patient.chiefComplaint].filter(Boolean).join(' · ')}</Text>
                  <Text style={s.small}>
                    {[r.etaMin != null && `도착 예정 ${r.etaMin}분`, r.distanceKm != null && `${r.distanceKm.toFixed(1)}km`, r.teamName].filter(Boolean).join(' · ')}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          {!sel ? (
            <Text style={[s.empty, { flex: 1 }]}>
              {lastAnswer?.callId === selectedId && lastAnswer?.result === 'REJECTED'
                ? '거절을 전달했어요. 구급대는 다음 병원으로 연결돼요.'
                : '보던 요청이 진행 목록에서 빠졌어요 (다른 병원 확정·취소 또는 시간 초과). 왼쪽에서 다시 골라 주세요.'}
            </Text>
          ) : (
          <>
          {/* 가운데: 환자 상세 */}
          <Detail key={sel.callId} r={sel} now={now} />

          {/* 오른쪽: 응답 */}
          <View style={s.right}>
            <View style={s.card}>
              <Text style={s.cardTitle}>수용 응답</Text>
              {DONE.has(sel.status) || sel.status === 'REJECTED' ? (
                <Text style={[s.doneText, { color: DONE.has(sel.status) ? RED : NAVY }]}>
                  {DONE.has(sel.status) ? '수락했어요' : '거절했어요'}
                  {sel.acceptor ? `\n${sel.acceptor}` : ''}
                </Text>
              ) : (
                <>
                  <Pressable accessibilityRole="button" disabled={!canAnswer} onPress={() => answer('ACCEPTED')} style={[s.btn, { backgroundColor: RED }, !canAnswer && { opacity: 0.5 }]}>
                    <Text style={[s.btnText, { color: '#fff', fontSize: 20 }]}>수락</Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => answer('DOCTOR_CHECKING')}
                    disabled={!canAnswer || sel.status === 'DOCTOR_CHECKING'}
                    style={[s.btn, s.btnOutline, (!canAnswer || sel.status === 'DOCTOR_CHECKING') && { opacity: 0.5 }]}>
                    <Text style={s.btnText}>의사 확인 후 회신</Text>
                    <Text style={s.small}>
                      {sel.status === 'DOCTOR_CHECKING' && sel.waitUntil
                        ? `회신까지 ${mmss((Date.parse(sel.waitUntil) - now) / 1000)}`
                        : '회신 제한 2:00'}
                    </Text>
                  </Pressable>
                  <Pressable accessibilityRole="button" disabled={!canAnswer} onPress={() => answer('REJECTED')} style={[s.btn, { backgroundColor: BG }, !canAnswer && { opacity: 0.5 }]}>
                    <Text style={s.btnText}>거절</Text>
                  </Pressable>
                </>
              )}
              {error && <Text style={[s.small, { color: RED, marginTop: 8 }]}>{error}</Text>}
            </View>

            {/* 담당의 확인: 문자 링크(TOSS 22·26-6) 준비 전이라 화면만 */}
            <View style={[s.card, { opacity: 0.55 }]} accessibilityState={{ disabled: true }}>
              <Text style={s.cardTitle}>담당의 확인</Text>
              <Text style={s.small}>환자 요약을 담당의 휴대폰으로 보내 바로 판단받을 수 있어요. (준비 중)</Text>
              <Text style={[s.label, { marginTop: 12 }]}>담당의</Text>
              <Text style={s.select}>당직 [의사 이름] ▾</Text>
              <Text style={[s.btn, s.btnNavy]}>요약 보내기 → 담당의 폰</Text>
            </View>
            <Text style={[s.card, s.btnText, { textAlign: 'center', opacity: 0.55 }]} accessibilityState={{ disabled: true }}>
              ☎ 구급대원과 직접 통화
            </Text>
          </View>
          </>
          )}
        </ScrollView>
      )}
    </View>
  );
}

function Detail({ r, now }: { r: HospitalRequest; now: number }) {
  const v = r.patient.vitalSigns;
  // 빨간 글씨: NEWS2 한 항목 3점 (목업에서 혈압 90/60, SpO₂ 91%가 빨강)
  const score = Object.fromEntries(
    news2({ ...v, consciousness: r.patient.consciousness }).params.map((p) => [p.key, p.score])
  );
  const tiles = [
    { label: '의식', value: r.patient.consciousness ?? '-', red: score.consciousness === 3 },
    { label: '혈압', value: v.bloodPressure ?? '-', red: score.systolic === 3 },
    { label: '맥박 · 호흡', value: `${v.pulse ?? '-'} · ${v.respiratoryRate ?? '-'}`, red: score.pulse === 3 || score.respiration === 3 },
    { label: '산소포화도', value: v.spo2 != null ? `${v.spo2}%` : '-', red: score.spo2 === 3 },
  ];
  const onset = r.patient.onsetAt
    ? `${hhmm(r.patient.onsetAt)} (약 ${Math.max(0, Math.round((now - Date.parse(r.patient.onsetAt)) / 60000))}분 전)`
    : null;
  const facts = [
    ['주증상', r.patient.chiefComplaint],
    ['발생 시각', onset],
    ['복용 약', r.patient.medications],
    ['수술 이력', r.patient.surgeryHistory],
    ['CPR', r.patient.cprInProgress == null ? null : r.patient.cprInProgress ? '시행 중' : '없음'],
    ['필요 진료', r.category ? CATEGORY[r.category]?.need : null],
  ];
  const speech = (globalThis as any).speechSynthesis as SpeechSynthesis | undefined;
  useEffect(() => () => speech?.cancel(), [speech]); // 다른 환자로 바꾸면 앞 환자 브리핑을 멈춤
  const replay = () => {
    if (!speech || !r.spokenScript) return;
    speech.cancel();
    const u = new SpeechSynthesisUtterance(r.spokenScript);
    u.lang = 'ko-KR';
    speech.speak(u);
  };
  const p = r.policy;

  return (
    <View style={s.center}>
      <View style={s.card}>
        <View style={[s.row, { gap: 12 }]}>
          <Text style={[s.badge, urgent(r) ? s.badgeRed : s.badgeGrey, { fontSize: 18, paddingVertical: 6 }]}>
            {r.ktasLevel ? `KTAS ${r.ktasLevel} ${KTAS_NAME[r.ktasLevel]}` : 'KTAS 미입력'}
          </Text>
          <Text style={s.detailTitle}>
            {title(r)}
            {ageSex(r.patient, true) ? ` · ${ageSex(r.patient, true)}` : ''}
          </Text>
        </View>
        <Text style={[s.small, { marginTop: 10, fontSize: 14 }]}>
          {[
            [r.teamName, r.paramedicName && `${r.paramedicName} 구급대원`].filter(Boolean).join(' '),
            `${hhmm(r.calledAt)} 수신`,
            r.etaMin != null && `도착 예정 ${r.etaMin}분${r.distanceKm != null ? ` (${r.distanceKm.toFixed(1)}km)` : ''}`,
          ]
            .filter(Boolean)
            .join(' · ')}
        </Text>
        <View style={[s.row, { gap: 8, marginTop: 14 }]}>
          {tiles.map((t) => (
            <View key={t.label} style={s.tile}>
              <Text style={s.label}>{t.label}</Text>
              <Text style={[s.tileValue, t.red && { color: RED }]}>{t.value}</Text>
            </View>
          ))}
        </View>
        <View style={s.factGrid}>
          {facts.map(([k, val]) => (
            <Text key={k} style={s.fact}>
              <Text style={{ fontWeight: '700' }}>{k} </Text>
              {val ?? '-'}
            </Text>
          ))}
        </View>
      </View>

      <View style={s.card}>
        <View style={[s.row, { justifyContent: 'space-between' }]}>
          <Text style={s.cardTitle}>AI 음성 브리핑</Text>
          {speech && r.spokenScript && (
            <Pressable accessibilityRole="button" onPress={replay} style={s.replay}>
              <Text style={s.btnText}>▷ 다시 듣기</Text>
            </Pressable>
          )}
        </View>
        <Text style={s.script}>“{r.spokenScript ?? '대본 기록이 없어요.'}”</Text>
        <Text style={s.small}>AI가 정리한 정보 · 구급대원 확인 완료</Text>
      </View>

      {!!r.parallelCount && (
        <View style={[s.card, { backgroundColor: '#E8EBF2' }]}>
          <Text style={[s.cardTitle, { marginBottom: 6 }]}>이 환자는 병원 {r.parallelCount}곳에 동시 요청 중</Text>
          <Text style={s.small}>
            {[
              r.ktasLevel && `KTAS ${r.ktasLevel}단계`,
              p?.intervalSec && p.step && `${p.intervalSec}초마다 ${p.step}곳씩 추가`,
              '먼저 수락한 병원으로 확정되며 나머지에는 즉시 안내됩니다',
            ]
              .filter(Boolean)
              .join(' · ')}
          </Text>
        </View>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: BG },
  row: { flexDirection: 'row', alignItems: 'center' },
  header: {
    backgroundColor: NAVY,
    paddingHorizontal: 28,
    paddingVertical: 14,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  logo: { backgroundColor: RED, color: '#fff', fontWeight: '800', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 6, marginRight: 14 },
  headerTitle: { color: '#fff', fontSize: 18, fontWeight: '700' },
  headerSub: { color: '#CBD5E1', fontSize: 13 },
  pill: { backgroundColor: '#2E3A57', borderRadius: 999, paddingHorizontal: 14, paddingVertical: 7, overflow: 'hidden' },
  pillText: { color: '#E5E7EB', fontSize: 14 },
  pillRed: { backgroundColor: RED, color: '#fff', fontWeight: '700', fontSize: 14 },
  pillWhite: { backgroundColor: '#fff', color: NAVY, fontWeight: '700', fontSize: 14 },
  staffInput: { color: '#fff', fontSize: 14, width: 110, padding: 0 },
  empty: { margin: 40, fontSize: 18, color: SUB },
  body: { flexDirection: 'row', gap: 20, padding: 24, alignItems: 'flex-start' },
  left: { width: 300, gap: 12 },
  center: { flex: 1, gap: 16, minWidth: 480 },
  right: { width: 280, gap: 12 },
  sectionTitle: { fontSize: 16, fontWeight: '700', color: SUB, marginBottom: 4 },
  card: { backgroundColor: '#fff', borderRadius: 14, padding: 20, borderWidth: 1, borderColor: '#E5E7EB' },
  listCard: { padding: 16, gap: 6 },
  listTitle: { fontSize: 18, fontWeight: '800', color: NAVY, marginTop: 6 },
  listLine: { fontSize: 14, color: '#374151' },
  badge: { fontSize: 13, fontWeight: '700', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 6, overflow: 'hidden', alignSelf: 'flex-start' },
  badgeRed: { backgroundColor: RED, color: '#fff' },
  badgeRedOutline: { borderWidth: 1.5, borderColor: RED, color: RED },
  badgeGrey: { backgroundColor: '#E5E7EB', color: '#374151' },
  small: { fontSize: 12, color: SUB },
  label: { fontSize: 12, color: SUB, fontWeight: '600' },
  cardTitle: { fontSize: 16, fontWeight: '700', color: NAVY, marginBottom: 12 },
  detailTitle: { fontSize: 26, fontWeight: '800', color: NAVY, flexShrink: 1 },
  tile: { flex: 1, backgroundColor: BG, borderRadius: 10, padding: 12, gap: 4 },
  tileValue: { fontSize: 20, fontWeight: '800', color: NAVY },
  factGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 10 },
  fact: { width: '49%', borderWidth: 1, borderColor: '#E5E7EB', borderRadius: 10, padding: 12, fontSize: 14, color: '#374151' },
  script: { fontSize: 15, lineHeight: 24, color: '#1F2937', marginBottom: 10 },
  replay: { borderWidth: 1, borderColor: '#D1D5DB', borderRadius: 10, paddingHorizontal: 14, paddingVertical: 8 },
  btn: { borderRadius: 10, paddingVertical: 14, alignItems: 'center', marginBottom: 10, overflow: 'hidden', textAlign: 'center' },
  btnOutline: { borderWidth: 2, borderColor: NAVY, backgroundColor: '#fff' },
  btnNavy: { backgroundColor: NAVY, color: '#fff', fontWeight: '700', marginTop: 10 },
  btnText: { fontSize: 16, fontWeight: '700', color: NAVY },
  doneText: { fontSize: 20, fontWeight: '800', textAlign: 'center', paddingVertical: 20 },
  select: { borderWidth: 1, borderColor: '#D1D5DB', borderRadius: 8, padding: 10, marginTop: 6, color: '#374151' },
});
