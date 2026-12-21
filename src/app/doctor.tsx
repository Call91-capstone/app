// 담당의 확인 화면 — 목업 "콜나인원 병원 대시보드" 6~8쪽. 폰 브라우저용 (/doctor?t=링크토큰)
// 간호사가 보낸 링크를 담당의가 열어 수용 가능/불가를 누른다. 누른 사람 이름이 기록된다 (TOSS 22·30)
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { decideDoctorLink, DoctorDecision, DoctorLink, getDoctorLink, mockDoctorLink } from '@/lib/hospital';
import { ageSex, arrivalMs, BG, prepList, CATEGORY, hhmm, KTAS_NAME, mmss, NAVY, RED, SUB, title, urgent } from '@/lib/hospital-format';
import { news2 } from '@/lib/news2';

export default function DoctorScreen() {
  const params = useLocalSearchParams<{ t?: string | string[] }>();
  const t = Array.isArray(params.t) ? params.t[0] : params.t; // ?t=a&t=b 이면 첫 값만
  const [link, setLink] = useState<DoctorLink | null>(null);
  const [isMock, setIsMock] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [name, setName] = useState('');
  // by: 이미 결정된 링크를 연 경우 결정한 사람 (방금 내가 누른 것과 구분)
  const [result, setResult] = useState<{ decision: DoctorDecision; at: string; by?: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  const sending = useRef(false); // 두 번 눌러도 한 번만 보냄

  useEffect(() => {
    if (!t) {
      // 링크 없이 열면 시연용 예시 (화면에 표시)
      setIsMock(true);
      setLink(mockDoctorLink());
      return;
    }
    getDoctorLink(t)
      .then((d) => {
        setLink(d);
        if (d.decided) setResult({ decision: d.decided.decision, at: d.decided.at, by: d.decided.name });
      })
      // 링크가 있는데 못 읽으면 예시로 바꾸지 않는다 (가짜 환자를 실제처럼 보이지 않게)
      .catch((e) => setLoadError(`환자 정보를 불러오지 못했어요. 링크가 만료됐거나 잘못됐을 수 있어요. (${(e as Error).message})`));
  }, [t]);

  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, []);

  if (loadError) return <Text style={[st.page, st.message]}>{loadError}</Text>;
  if (!link) return <Text style={[st.page, st.message]}>불러오는 중…</Text>;

  const r = link.request;
  const left = (Date.parse(link.expiresAt) - now) / 1000;
  const expired = Number.isFinite(left) && left <= 0;

  const decide = async (decision: DoctorDecision) => {
    if (sending.current || !name.trim() || expired) return;
    setError(null);
    const at = new Date().toISOString();
    if (isMock) {
      setResult({ decision, at });
      return;
    }
    sending.current = true;
    try {
      await decideDoctorLink(t!, decision, name.trim());
      setResult({ decision, at });
    } catch (e) {
      const msg = (e as Error).message;
      // call()의 오류 문구 끝이 '→ 상태코드'
      const code = Number(msg.match(/→ (\d{3})$/)?.[1]);
      if (code === 409) {
        // 다른 의사·응급실 화면·전화가 먼저 결정함 → 누가 했는지 다시 읽어 결과로
        const d = await getDoctorLink(t!).catch(() => null);
        if (d?.decided) setResult({ decision: d.decided.decision, at: d.decided.at, by: d.decided.name });
        else setError('이미 결정된 요청이에요. 응급실 화면에서 확인해 주세요.');
      } else if (code === 404 || code === 410) {
        setError('링크가 만료됐어요. 응급실에 직접 알려 주세요.');
      } else {
        setError(`전달하지 못했어요. 다시 눌러 주세요. (${msg})`);
      }
    } finally {
      sending.current = false;
    }
  };

  if (result) return <Result link={link} decision={result.decision} at={result.at} by={result.by} now={now} isMock={isMock} />;

  const v = r.patient.vitalSigns;
  const score = Object.fromEntries(news2({ ...v, consciousness: r.patient.consciousness }).params.map((p) => [p.key, p.score]));
  const tiles = [
    { label: '혈압', value: v.bloodPressure ?? '-', red: score.systolic === 3 },
    { label: '산소포화도', value: v.spo2 != null ? `${v.spo2}%` : '-', red: score.spo2 === 3 },
    { label: '맥박 · 호흡', value: `${v.pulse ?? '-'} · ${v.respiratoryRate ?? '-'}`, red: score.pulse === 3 || score.respiration === 3 },
    { label: '의식', value: r.patient.consciousness ?? '-', red: score.consciousness === 3 },
  ];
  const facts = [
    ['주증상', [r.patient.chiefComplaint, r.patient.onsetAt && `(${hhmm(r.patient.onsetAt)} 발생)`].filter(Boolean).join(' ')],
    ['복용 약', r.patient.medications],
    ['수술 이력', r.patient.surgeryHistory],
    ['필요 진료', r.category ? CATEGORY[r.category]?.need : null],
  ].filter(([, val]) => val);
  const speech = (globalThis as any).speechSynthesis as SpeechSynthesis | undefined;
  const canAnswer = !!name.trim() && !expired;

  return (
    <View style={st.page}>
      <View style={st.header}>
        <View style={[st.row, { gap: 12, flexShrink: 1 }]}>
          <Text style={st.logo}>119</Text>
          <View style={{ flexShrink: 1 }}>
            <Text style={st.headerTitle}>담당의 확인 요청</Text>
            <Text style={st.headerSub}>
              {[link.requestedBy, hhmm(link.requestedAt)].filter(Boolean).join(' · ')}
              {isMock ? ' · 시연용 예시' : ''}
            </Text>
          </View>
        </View>
        <Text style={[st.timer, expired && { backgroundColor: RED }]} accessibilityRole="timer" accessibilityLabel="회신 남은 시간">
          {expired ? '회신 시간 지남' : `회신 ${mmss(left)}`}
        </Text>
      </View>

      <ScrollView contentContainerStyle={st.body}>
        <View style={[st.card, { borderColor: RED, borderWidth: 2 }]}>
          <View style={[st.row, { gap: 10 }]}>
            <Text style={[st.badge, urgent(r) ? { backgroundColor: RED, color: '#fff' } : { backgroundColor: '#E5E7EB', color: '#374151' }]}>
              {r.ktasLevel ? `KTAS ${r.ktasLevel}` : 'KTAS 미입력'}
            </Text>
            {r.etaMin != null && <Text style={st.sub}>도착 예정 {r.etaMin}분</Text>}
          </View>
          <Text style={st.title}>
            {title(r)}
            {ageSex(r.patient, true) ? `\n${ageSex(r.patient, true)}` : ''}
          </Text>
        </View>

        <View style={st.grid}>
          {tiles.map((x) => (
            <View key={x.label} style={[st.card, st.tile]}>
              <Text style={st.sub}>{x.label}</Text>
              <Text style={[st.tileValue, x.red && { color: RED }]}>{x.value}</Text>
            </View>
          ))}
        </View>

        {facts.length > 0 && (
          <View style={st.card}>
            {facts.map(([k, val]) => (
              <Text key={k} style={st.fact}>
                {k} · {val}
              </Text>
            ))}
          </View>
        )}

        {speech && r.spokenScript && (
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              speech.cancel();
              const u = new SpeechSynthesisUtterance(r.spokenScript!);
              u.lang = 'ko-KR';
              speech.speak(u);
            }}
            style={[st.card, { alignItems: 'center' }]}>
            <Text style={st.btnText} accessibilityLabel="AI 브리핑 듣기">🔈 AI 브리핑 듣기</Text>
          </Pressable>
        )}

        <View style={st.card}>
          <Text style={[st.sub, { marginBottom: 6 }]}>성함 · 직책 (필수, 판단 기록에 남아요)</Text>
          <TextInput
            value={name}
            onChangeText={setName}
            placeholder="예: 심장내과 김○○ 교수"
            placeholderTextColor="#9CA3AF"
            accessibilityLabel="성함과 직책"
            maxLength={40}
            style={st.input}
          />
        </View>
        {expired ? (
          <Text style={[st.sub, { color: RED }]} accessibilityRole="alert">
            회신 시간이 지났어요. 응급실에 직접 알려 주세요.
          </Text>
        ) : !name.trim() ? (
          <Text style={st.sub}>성함·직책을 넣으면 아래 버튼을 누를 수 있어요.</Text>
        ) : null}
        {error && (
          <Text style={[st.sub, { color: RED }]} accessibilityRole="alert">
            {error}
          </Text>
        )}
      </ScrollView>

      <View style={[st.row, st.footer]}>
        <Pressable
          accessibilityRole="button"
          disabled={!canAnswer}
          onPress={() => decide('REJECTED')}
          style={[st.bigBtn, { borderWidth: 2, borderColor: NAVY, backgroundColor: '#fff' }, !canAnswer && { opacity: 0.4 }]}>
          <Text style={[st.bigBtnText, { color: NAVY }]}>수용 불가</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          disabled={!canAnswer}
          onPress={() => decide('ACCEPTED')}
          style={[st.bigBtn, { backgroundColor: RED }, !canAnswer && { opacity: 0.4 }]}>
          <Text style={[st.bigBtnText, { color: '#fff' }]}>수용 가능</Text>
        </Pressable>
      </View>
    </View>
  );
}

// 목업 7쪽(수용 승인 완료) · 8쪽(수용 불가 전달됨)
function Result({ link, decision, at, by, now, isMock }: { link: DoctorLink; decision: DoctorDecision; at: string; by?: string; now: number; isMock: boolean }) {
  const r = link.request;
  const ok = decision === 'ACCEPTED';
  const left = (arrivalMs(r) - now) / 1000;
  // 결과 버튼이 수용 버튼과 같은 자리라, 두 번 누른 두 번째 탭이 바로 화면을 넘기지 않게 잠깐 막음
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setReady(true), 1000);
    return () => clearTimeout(t);
  }, []);
  const summary = [r.ktasLevel && `KTAS ${r.ktasLevel}`, title(r), ageSex(r.patient)].filter(Boolean).join(' · ');

  return (
    <View style={st.page}>
      <View style={[st.hero, { backgroundColor: ok ? RED : NAVY }]}>
        <Text style={st.heroIcon} accessibilityElementsHidden importantForAccessibility="no">
          {ok ? '✓' : '−'}
        </Text>
        <Text style={st.heroTitle}>{ok ? '수용 승인 완료' : '수용 불가 전달됨'}</Text>
        <Text style={st.heroSub}>
          {by
            ? `이미 결정된 요청이에요 · ${by} · ${hhmm(at)}`
            : ok
              ? '응급실에 전달했고, 구급대에 안내 중이에요'
              : '구급대는 다음 병원으로 바로 연결돼요'}
        </Text>
        {isMock && <Text style={[st.heroSub, { marginTop: 6 }]}>(시연용 예시 — 서버에 보내지 않았어요)</Text>}
      </View>
      <ScrollView contentContainerStyle={st.body}>
        {ok ? (
          <View style={[st.card, st.row, { justifyContent: 'space-between' }]}>
            <View>
              <Text style={st.sub}>도착까지</Text>
              <Text style={st.countdown} accessibilityRole="timer" accessibilityLabel="도착까지 남은 시간">
                {Number.isFinite(left) ? mmss(left) : '미정'}
              </Text>
            </View>
            <View style={{ alignItems: 'flex-end', flexShrink: 1 }}>
              <Text style={[st.btnText, { fontSize: 17 }]}>
                {[r.ktasLevel && `KTAS ${r.ktasLevel}`, ageSex(r.patient)].filter(Boolean).join(' · ')}
              </Text>
              <Text style={st.sub}>{title(r)}</Text>
            </View>
          </View>
        ) : (
          <View style={st.card}>
            <Text style={[st.btnText, { fontSize: 17 }]}>{summary}</Text>
            <Text style={st.sub}>{hhmm(at)} 응답 · 응급실 화면에도 반영됐어요</Text>
          </View>
        )}
        {ok && (
          // shortcut: 항목별 준비 상태는 응급실 화면 체크가 server에 없어 이름만 보여 줌, 공유가 필요하면 server에 저장
          <View style={st.card}>
            <Text style={[st.btnText, { marginBottom: 8 }]}>응급실 준비 항목</Text>
            {prepList(r).map((p) => (
              <Text key={p} style={st.fact}>
                · {p}
              </Text>
            ))}
          </View>
        )}
        <View style={[st.card, { backgroundColor: ok ? '#FBEDED' : '#E8EBF2', borderWidth: 0 }]}>
          <Text style={st.fact}>
            {ok ? '다른 병원 요청은 자동으로 종료 안내돼요.' : '상황이 바뀌면 응급실에서 구급대원과 직접 통화할 수 있어요.'}
          </Text>
        </View>
      </ScrollView>
      <View style={st.footer}>
        <Pressable accessibilityRole="link" disabled={!ready} onPress={() => router.push('/hospital')} style={[st.bigBtn, ok ? { backgroundColor: NAVY } : { borderWidth: 2, borderColor: NAVY }]}>
            <Text style={[st.bigBtnText, { color: ok ? '#fff' : NAVY }]}>응급실 화면에서 보기 →</Text>
        </Pressable>
      </View>
    </View>
  );
}

const st = StyleSheet.create({
  page: { flex: 1, backgroundColor: BG, width: '100%', maxWidth: 480, alignSelf: 'center' },
  message: { padding: 32, fontSize: 17, color: SUB, lineHeight: 26 },
  row: { flexDirection: 'row', alignItems: 'center' },
  header: { backgroundColor: NAVY, padding: 18, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 10 },
  logo: { backgroundColor: RED, color: '#fff', fontWeight: '800', fontSize: 16, paddingHorizontal: 10, paddingVertical: 5, borderRadius: 6, overflow: 'hidden' },
  headerTitle: { color: '#fff', fontSize: 20, fontWeight: '800' },
  headerSub: { color: '#CBD5E1', fontSize: 13, marginTop: 2 },
  timer: { backgroundColor: '#2E3A57', color: '#fff', fontWeight: '800', fontSize: 16, paddingHorizontal: 14, paddingVertical: 8, borderRadius: 999, overflow: 'hidden' },
  body: { padding: 16, gap: 12 },
  card: { backgroundColor: '#fff', borderRadius: 16, padding: 18, borderWidth: 1, borderColor: '#E5E7EB' },
  badge: { fontSize: 15, fontWeight: '800', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 6, overflow: 'hidden' },
  sub: { fontSize: 14, color: SUB },
  title: { fontSize: 26, fontWeight: '900', color: NAVY, marginTop: 10, lineHeight: 34 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  tile: { width: '47%', flexGrow: 1, gap: 4 },
  tileValue: { fontSize: 24, fontWeight: '900', color: NAVY },
  fact: { fontSize: 16, color: '#374151', lineHeight: 26 },
  input: { borderWidth: 1, borderColor: '#D1D5DB', borderRadius: 10, padding: 12, fontSize: 16 },
  btnText: { fontSize: 16, fontWeight: '800', color: NAVY },
  footer: { padding: 16, gap: 12 },
  bigBtn: { flex: 1, borderRadius: 16, paddingVertical: 18, alignItems: 'center' },
  bigBtnText: { fontSize: 19, fontWeight: '900' },
  hero: { alignItems: 'center', paddingVertical: 36, paddingHorizontal: 20 },
  heroIcon: { color: '#fff', fontSize: 40, fontWeight: '900', width: 64, height: 64, lineHeight: 60, textAlign: 'center', borderWidth: 4, borderColor: '#fff', borderRadius: 32, marginBottom: 14 },
  heroTitle: { color: '#fff', fontSize: 28, fontWeight: '900' },
  heroSub: { color: '#F3F4F6', fontSize: 15, marginTop: 8, textAlign: 'center' },
  countdown: { fontSize: 42, fontWeight: '900', color: NAVY },
});
