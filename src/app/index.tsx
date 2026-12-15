import React, { useState, useEffect, useRef } from 'react';
import {
  StyleSheet,
  Text,
  View,
  TouchableOpacity,
  Animated,
  StatusBar,
  ScrollView,
  Alert,
  PanResponder,
  Modal,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import * as Haptics from 'expo-haptics';
import * as Location from 'expo-location';
import {
  useAudioRecorder,
  useAudioRecorderState,
  AudioModule,
  RecordingPresets,
  setAudioModeAsync,
} from 'expo-audio';
import { BottomTabInset } from '@/constants/theme';
import * as api from '@/lib/api';
import { news2, RISK_COLOR, RISK_LABEL, SCORE_COLOR, type News2Result } from '@/lib/news2';

type Step = 1 | 2 | 3 | 3.5 | 4;
type CallStatus = '대기' | '발신 중' | '의사 확인 중' | '수락 확인 중' | '수락' | '거절';

interface ClassificationResult {
  condition: string;
  requiredFacilities: string[];
  transcript: string;
  risk: News2Result;
}

interface HospitalCall {
  id: string;
  callId: number;
  name: string;
  distance: number;
  etaMin: number;
  status: CallStatus;
  acceptor: string | null;
}

const STATUS_LABEL: Record<api.ServerCallStatus, CallStatus> = {
  QUEUED: '대기',
  DIALING: '발신 중',
  DOCTOR_CHECKING: '의사 확인 중',
  CONFIRMING: '수락 확인 중', // 간호사가 수락 같은 말을 해서 AI가 "네/아니요"로 다시 묻는 중
  ACCEPTED: '수락',
  SELECTED: '수락',
  REJECTED: '거절',
  NO_ANSWER: '거절',
  CANCELLED: '거절',
};

// KTAS 단계 이름. 12/15 교수님 피드백: AI가 매기지 않고 구급대원이 직접 고른다
const KTAS_LEVELS = [
  { level: 1, name: '소생' },
  { level: 2, name: '긴급' },
  { level: 3, name: '응급' },
  { level: 4, name: '준응급' },
  { level: 5, name: '비응급' },
];

const toResult = (v: api.VoiceResult): ClassificationResult => ({
  condition: v.items.emergencyType ?? v.items.chiefComplaint ?? '기타',
  // 서버가 필요 시설을 주지 않아, 그 자리에 AI가 되묻는 질문을 보여 준다
  requiredFacilities: v.questions ?? [],
  transcript: v.transcript ? `“${v.transcript}”` : '',
  risk: news2(v.items),
});

export default function HomeScreen() {
  const [step, setStep] = useState<Step>(1);
  const [isNightMode, setIsNightMode] = useState(true);

  const [coords, setCoords] = useState<{ lat: number; lng: number }>({
    lat: 35.1799,
    lng: 128.1076,
  });

  const audioRecorder = useAudioRecorder({ ...RecordingPresets.HIGH_QUALITY, isMeteringEnabled: true });
  // 녹음 중 목소리 크기(0~1)를 0.1초마다 받아 막대에 보여 준다: 말해도 막대가 안 움직이면 마이크가 소리를 못 듣는 것
  const recorderState = useAudioRecorderState(audioRecorder, 100);
  const [levels, setLevels] = useState<number[]>(() => Array(20).fill(0));
  const [isRecording, setIsRecording] = useState(false);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const dispatchIdRef = useRef<number | null>(null);
  const voiceRef = useRef<api.VoiceResult | null>(null);
  const [ktas, setKtas] = useState<number | null>(null); // 화면 표시용. 호출에 쓰는 값은 voiceRef.current.ktasLevel
  const callsStartedForRef = useRef<number | null>(null); // 같은 출동에 호출 시작을 두 번 보내지 않게
  const [aiResult, setAiResult] = useState<ClassificationResult | null>(null);

  const [callSeconds, setCallSeconds] = useState(0);
  const [hospitals, setHospitals] = useState<HospitalCall[]>([]);
  const [selectedHospital, setSelectedHospital] = useState<HospitalCall | null>(null);
  const [waitSeconds, setWaitSeconds] = useState(0);

  const [totalEtaSec, setTotalEtaSec] = useState(240);
  const [arrivalSec, setArrivalSec] = useState(240);
  const [callDurationSec, setCallDurationSec] = useState(0);
  const [isMicOn, setIsMicOn] = useState(true);
  const [isSpeakerOn, setIsSpeakerOn] = useState(true);
  const [showEndModal, setShowEndModal] = useState(false);

  const theme = {
    bg: isNightMode ? '#000000' : '#FFFFFF',
    card: isNightMode ? '#0D0E11' : '#F4F5F7',
    cardElevated: isNightMode ? '#141619' : '#FFFFFF',
    border: isNightMode ? '#262930' : '#D1D5DB',
    text: isNightMode ? '#FFFFFF' : '#000000',
    subText: isNightMode ? '#A1A1AA' : '#4B5563',
    pillBg: isNightMode ? '#141619' : '#E5E7EB',
  };

  const pulseAnim = useRef(new Animated.Value(1)).current;

  const [callSliderW, setCallSliderW] = useState(0);
  const callSlideAnim = useRef(new Animated.Value(0)).current;
  const maxCallSlideRef = useRef(0);
  maxCallSlideRef.current = Math.max(0, callSliderW - 68);

  const startCallPanResponder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderMove: (_, g) => {
        const x = Math.max(0, Math.min(g.dx, maxCallSlideRef.current));
        callSlideAnim.setValue(x);
      },
      onPanResponderRelease: (_, g) => {
        const reached = maxCallSlideRef.current > 0 && g.dx >= maxCallSlideRef.current * 0.75;
        if (reached && voiceRef.current?.ktasLevel == null) {
          // KTAS를 고르기 전에는 호출하지 않는다 (서버도 KTAS 없으면 호출을 거부)
          Animated.spring(callSlideAnim, { toValue: 0, useNativeDriver: false }).start();
          Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
          Alert.alert('KTAS를 먼저 고르세요', '위의 KTAS 1~5 중 하나를 눌러 주세요.');
          return;
        }
        if (reached) {
          Animated.timing(callSlideAnim, {
            toValue: maxCallSlideRef.current,
            duration: 120,
            useNativeDriver: false,
          }).start(() => {
            callSlideAnim.setValue(0);
            setStep(2);
          });
        } else {
          Animated.spring(callSlideAnim, {
            toValue: 0,
            useNativeDriver: false,
          }).start();
        }
      },
    })
  ).current;

  const [endCallSliderW, setEndCallSliderW] = useState(0);
  const endCallSlideAnim = useRef(new Animated.Value(0)).current;
  const maxEndCallSlideRef = useRef(0);
  maxEndCallSlideRef.current = Math.max(0, endCallSliderW - 64);

  const endCallPanResponder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderMove: (_, g) => {
        const x = Math.max(0, Math.min(g.dx, maxEndCallSlideRef.current));
        endCallSlideAnim.setValue(x);
      },
      onPanResponderRelease: (_, g) => {
        if (maxEndCallSlideRef.current > 0 && g.dx >= maxEndCallSlideRef.current * 0.75) {
          Animated.timing(endCallSlideAnim, {
            toValue: maxEndCallSlideRef.current,
            duration: 120,
            useNativeDriver: false,
          }).start(() => {
            Alert.alert('통화 종료', '병원 직통 통화가 종료되었습니다.');
            endCallSlideAnim.setValue(0);
          });
        } else {
          Animated.spring(endCallSlideAnim, {
            toValue: 0,
            useNativeDriver: false,
          }).start();
        }
      },
    })
  ).current;

  const [pressingId, setPressingId] = useState<string | null>(null);
  const holdAnim = useRef(new Animated.Value(0)).current;

  const handleHoldStart = (hospital: HospitalCall) => {
    setPressingId(hospital.id);
    holdAnim.setValue(0);

    Animated.timing(holdAnim, {
      toValue: 1,
      duration: 1000,
      useNativeDriver: false,
    }).start(({ finished }) => {
      if (finished) {
        setPressingId(null);
        holdAnim.setValue(0);
        setSelectedHospital(hospital);
        setStep(3.5);
      }
    });
  };

  const handleHoldEnd = () => {
    holdAnim.stopAnimation();
    holdAnim.setValue(0);
    setPressingId(null);
  };

  // 전체 호출 취소: 1.5초 꾹 누르면 버튼 배경이 왼쪽→오른쪽 빨간색으로 채워지고, 다 차면 취소
  const [isCancelling, setIsCancelling] = useState(false);
  const cancelHoldAnim = useRef(new Animated.Value(0)).current;

  const handleCancelHoldStart = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    setIsCancelling(true);
    cancelHoldAnim.setValue(0);
    Animated.timing(cancelHoldAnim, {
      toValue: 1,
      duration: 1500,
      useNativeDriver: false,
    }).start(async ({ finished }) => {
      if (!finished) return;
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
      try {
        if (dispatchIdRef.current != null) await api.cancelAllCalls(dispatchIdRef.current);
        Alert.alert('호출 취소', '전체 병원 호출이 취소되었습니다.');
        resetAllToHome();
      } catch (e) {
        Alert.alert('호출 취소 실패', String(e));
      } finally {
        setIsCancelling(false);
        cancelHoldAnim.setValue(0);
      }
    });
  };

  const handleCancelHoldEnd = () => {
    cancelHoldAnim.stopAnimation();
    cancelHoldAnim.setValue(0);
    setIsCancelling(false);
  };

  const [isEndingMission, setIsEndingMission] = useState(false);
  const missionHoldAnim = useRef(new Animated.Value(0)).current;

  const handleMissionHoldStart = () => {
    setIsEndingMission(true);
    missionHoldAnim.setValue(0);

    Animated.timing(missionHoldAnim, {
      toValue: 1,
      duration: 1500,
      useNativeDriver: false,
    }).start(({ finished }) => {
      if (finished) {
        setIsEndingMission(false);
        missionHoldAnim.setValue(0);
        setShowEndModal(false);
        const id = dispatchIdRef.current;
        if (id != null) api.closeDispatch(id).catch((e) => console.warn('출동 종료 기록 실패:', e));
        resetAllToHome();
      }
    });
  };

  const handleMissionHoldEnd = () => {
    missionHoldAnim.stopAnimation();
    missionHoldAnim.setValue(0);
    setIsEndingMission(false);
  };

  useEffect(() => {
    (async () => {
      try {
        const { status } = await Location.requestForegroundPermissionsAsync();
        if (status !== 'granted') return;
        const currentLoc = await Location.getCurrentPositionAsync({
          accuracy: Location.Accuracy.Balanced,
        });
        setCoords({
          lat: currentLoc.coords.latitude,
          lng: currentLoc.coords.longitude,
        });
      } catch (e) {}
    })();
  }, []);

  useEffect(() => {
    if (!isRecording) {
      setLevels(Array(20).fill(0));
      return;
    }
    // metering은 dBFS(-160 조용 ~ 0 최대): -60dB 아래는 0, 0dB는 1
    const level = Math.min(1, Math.max(0, ((recorderState.metering ?? -160) + 60) / 60));
    setLevels((prev) => [...prev.slice(1), level]);
  }, [isRecording, recorderState.metering, recorderState.durationMillis]);

  useEffect(() => {
    if (isRecording) {
      Animated.loop(
        Animated.sequence([
          Animated.timing(pulseAnim, { toValue: 1.08, duration: 600, useNativeDriver: true }),
          Animated.timing(pulseAnim, { toValue: 1, duration: 600, useNativeDriver: true }),
        ])
      ).start();
    } else {
      pulseAnim.stopAnimation();
      pulseAnim.setValue(1);
    }
  }, [isRecording]);

  // 2단계(호출 중)와 3단계(수락 병원 보기)에서는 늦게 수락하는 병원도 보이도록 계속 조회
  const isCalling = step === 2 || step === 3;
  useEffect(() => {
    if (!isCalling) return;

    const dispatchId = dispatchIdRef.current;
    if (dispatchId == null || !voiceRef.current) return;

    const firstTime = callsStartedForRef.current !== dispatchId;
    if (firstTime) {
      setCallSeconds(0);
      setHospitals([]);
    }
    let stopped = false;
    const timer = setInterval(() => setCallSeconds((prev) => prev + 1), 1000);

    const refresh = async () => {
      const calls = await api.getCalls(dispatchId);
      if (stopped) return;
      setHospitals(
        calls.map((c) => ({
          id: String(c.id),
          callId: c.id,
          name: c.hospitalName,
          distance: Math.round((c.distanceKm ?? 0) * 10) / 10,
          etaMin: c.etaMin ?? 0,
          status: STATUS_LABEL[c.status] ?? '대기', // 서버에 새 상태가 생겨도 빈칸 대신 '대기'
          acceptor: c.acceptor ?? null,
        }))
      );
    };

    let poll: ReturnType<typeof setInterval> | undefined;
    (async () => {
      try {
        if (firstTime) {
          await api.confirmPatient(dispatchId, voiceRef.current!.items, voiceRef.current!.ktasLevel!);
          await api.startCalls(dispatchId);
          callsStartedForRef.current = dispatchId;
        }
        if (stopped) return;
        await refresh().catch((e) => console.warn('호출 상태 조회 실패:', e));
        if (stopped) return;
        poll = setInterval(() => refresh().catch((e) => console.warn('호출 상태 조회 실패:', e)), 2000);
      } catch (e) {
        console.error('병원 호출 시작 실패:', e);
        Alert.alert('호출 실패', String(e));
      }
    })();

    return () => {
      stopped = true;
      clearInterval(timer);
      if (poll) clearInterval(poll);
    };
  }, [isCalling]);

  useEffect(() => {
    if (step !== 3) return;
    setWaitSeconds(0);
    const interval = setInterval(() => {
      setWaitSeconds((prev) => prev + 1);
    }, 1000);
    return () => clearInterval(interval);
  }, [step]);

  useEffect(() => {
    if (step !== 3.5) return;
    let t: ReturnType<typeof setTimeout> | undefined;
    let cancelled = false;
    (async () => {
      try {
        if (dispatchIdRef.current != null && selectedHospital) {
          await api.selectHospital(dispatchIdRef.current, selectedHospital.callId);
        }
      } catch (e) {
        console.error('병원 선택 실패:', e);
        Alert.alert('병원 선택 실패', String(e));
        if (!cancelled) setStep(3);
        return;
      }
      if (cancelled) return;
      t = setTimeout(() => {
      if (selectedHospital) {
        const sec = selectedHospital.etaMin * 60;
        setTotalEtaSec(sec);
        setArrivalSec(sec);
      }
      setStep(4);
      }, 2000);
    })();
    return () => {
      cancelled = true;
      if (t) clearTimeout(t);
    };
  }, [step]);

  useEffect(() => {
    if (step !== 4) return;
    setCallDurationSec(0);
    endCallSlideAnim.setValue(0);
    const interval = setInterval(() => {
      setArrivalSec((prev) => (prev > 0 ? prev - 1 : 0));
      setCallDurationSec((prev) => prev + 1);
    }, 1000);
    return () => clearInterval(interval);
  }, [step]);

  const formatTime = (sec: number) => {
    const m = String(Math.floor(sec / 60)).padStart(2, '0');
    const s = String(sec % 60).padStart(2, '0');
    return `${m}:${s}`;
  };

  const renderStepHeader = (title: string, currentNum: number) => (
    <View style={styles.topNav}>
      <View style={styles.topNavRow}>
        <Text style={[styles.topNavTitle, { color: theme.text }]}>{title}</Text>
        <Text style={[styles.topNavStep, { color: theme.subText }]}>{currentNum} / 4</Text>
      </View>
      <View style={styles.progressBarRow}>
        {[1, 2, 3, 4].map((num) => (
          <View
            key={num}
            style={[
              styles.progressSegment,
              { backgroundColor: isNightMode ? '#262930' : '#E5E7EB' },
              num < currentNum && { backgroundColor: '#22C55E' },
              num === currentNum && { backgroundColor: isNightMode ? '#FFFFFF' : '#111827' },
            ]}
          />
        ))}
      </View>
    </View>
  );

  const handleMicToggle = async () => {
    try {
      if (!isRecording) {
        const status = await AudioModule.requestRecordingPermissionsAsync();
        if (!status.granted) {
          Alert.alert('권한 필요', '설정에서 마이크 권한을 허용해 주세요.');
          return;
        }
        // iOS는 녹음 모드를 켜야 녹음할 수 있다 (무음 모드에서도 녹음)
        await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
        await audioRecorder.prepareToRecordAsync();
        audioRecorder.record();
        setIsRecording(true);
      } else {
        setIsRecording(false);
        await audioRecorder.stop();
        const uri = audioRecorder.uri;
        if (!uri) throw new Error('녹음 파일이 없습니다');
        setIsAnalyzing(true);
        try {
          if (dispatchIdRef.current == null) {
            dispatchIdRef.current = await api.createDispatch(coords.lat, coords.lng);
          }
          const v = await api.uploadVoice(dispatchIdRef.current, uri);
          voiceRef.current = v;
          setKtas(v.ktasLevel);
          setAiResult(toResult(v));
        } catch (e) {
          console.error('음성 분석 실패:', e);
          Alert.alert('음성 분석 실패', '서버 연결이나 녹음을 확인하고 다시 말해 주세요.\n' + String(e));
        } finally {
          setIsAnalyzing(false);
        }
      }
    } catch (e) {
      console.error('마이크 오류:', e);
      setIsRecording(false);
    }
  };

  const resetAllToHome = () => {
    dispatchIdRef.current = null;
    voiceRef.current = null;
    setKtas(null);
    setIsRecording(false);
    setAiResult(null);
    setSelectedHospital(null);
    setPressingId(null);
    holdAnim.setValue(0);
    callSlideAnim.setValue(0);
    endCallSlideAnim.setValue(0);
    setStep(1);
  };

  if (step === 1) {
    return (
      <SafeAreaView style={[styles.container, { backgroundColor: theme.bg }]}>
        <StatusBar barStyle={isNightMode ? 'light-content' : 'dark-content'} />
        {renderStepHeader('AI 음성 호출', 1)}

        <View style={styles.teamHeaderRow}>
          <View style={styles.teamLeft}>
            <View style={styles.badge119}>
              <Text style={styles.badge119Text}>119</Text>
            </View>
            <View>
              <Text style={[styles.teamName, { color: theme.text }]}>진주소방서 구급대</Text>
              <Text style={[styles.memberName, { color: theme.subText }]}>민선규 구급대원</Text>
            </View>
          </View>

          <TouchableOpacity
            style={[
              styles.nightToggleBtn,
              { backgroundColor: theme.cardElevated, borderColor: theme.border },
            ]}
            onPress={() => setIsNightMode(!isNightMode)}
          >
            <Text style={[styles.nightToggleText, { color: theme.text }]}>
              {isNightMode ? '🌙 야간' : '☀️ 주간'}
            </Text>
          </TouchableOpacity>
        </View>

        {!aiResult ? (
          <View style={styles.voiceIdleWrapper}>
            <View style={styles.voiceGuideBlock}>
              <Text style={[styles.voiceTitle, { color: theme.text }]}>
                {isRecording ? '환자 상태를 듣고 있습니다' : '환자 상태를 말하세요'}
              </Text>
              <Text style={[styles.voiceSub, { color: theme.subText }]}>
                나이 · 성별 · 주요 증상
              </Text>
              <Text style={[styles.voiceExample, { color: theme.subText }]}>
                예) “30대 남성, 약물 과다복용, 의식 저하”
              </Text>
            </View>

            <View style={styles.bigMicArea}>
              <Animated.View style={{ transform: [{ scale: pulseAnim }] }}>
                <TouchableOpacity
                  activeOpacity={0.85}
                  style={[
                    styles.bigMicCircle,
                    { backgroundColor: isRecording ? '#E11D48' : '#56B4F9' },
                  ]}
                  onPress={handleMicToggle}
                  disabled={isAnalyzing}
                >
                  <Text style={styles.bigMicEmoji}>{isRecording ? '⏹' : '🎙️'}</Text>
                  <Text
                    style={[
                      styles.bigMicLabel,
                      { color: isRecording ? '#FFFFFF' : '#05080D' },
                    ]}
                  >
                    {isRecording ? '녹음 끝내기' : '눌러서 말하기'}
                  </Text>
                </TouchableOpacity>
              </Animated.View>
            </View>

            <View style={styles.dotWaveRow}>
              {Array.from({ length: 20 }).map((_, idx) => (
                <View
                  key={idx}
                  style={[
                    styles.dotWaveItem,
                    {
                      height: 5 + levels[idx] * 40,
                      backgroundColor: isRecording
                        ? idx % 2 === 0
                          ? '#E11D48'
                          : '#F87171'
                        : isNightMode
                        ? '#2E323B'
                        : '#CBD5E1',
                    },
                  ]}
                />
              ))}
            </View>

            <View
              style={[
                styles.bottomSpeechBox,
                { backgroundColor: theme.card, borderColor: theme.border },
              ]}
            >
              <Text style={[styles.bottomSpeechText, { color: theme.subText }]}>
                {isRecording
                  ? '🔴 음성 인식 중... 말씀 후 버튼을 다시 누르세요'
                  : isAnalyzing
                  ? '⏳ AI가 분석하고 있습니다...'
                  : '말씀하시면 여기에 글자로 나옵니다'}
              </Text>
            </View>
          </View>
        ) : (
          <View style={styles.resultWrapper}>
            <View style={[styles.aiResultCard, { backgroundColor: theme.card }]}>
              {/* 12/15 화면 정리: 내용이 많아도 카드 안에서만 스크롤 (아래 버튼과 겹치지 않게) */}
              <ScrollView contentContainerStyle={{ paddingBottom: 4 }} showsVerticalScrollIndicator={false}>
                <Text style={[styles.conditionHugeText, { color: theme.text }]}>{aiResult.condition}</Text>

                <Text style={[styles.facilityHeading, { color: theme.subText }]}>KTAS 선택 (필수)</Text>
                <View style={[styles.facilityChipRow, { marginBottom: 18 }]} accessibilityRole="radiogroup">
                  {KTAS_LEVELS.map(({ level, name }) => {
                    const selected = ktas === level;
                    return (
                      <TouchableOpacity
                        key={level}
                        accessibilityRole="radio"
                        accessibilityState={{ selected }}
                        accessibilityLabel={`KTAS ${level} ${name}`}
                        onPress={() => {
                          if (voiceRef.current) voiceRef.current.ktasLevel = level;
                          setKtas(level);
                          Haptics.selectionAsync();
                        }}
                        style={[
                          styles.ktasChip,
                          selected
                            ? { backgroundColor: '#EAB308', borderColor: '#EAB308' }
                            : { backgroundColor: theme.cardElevated, borderColor: theme.border },
                        ]}
                      >
                        <Text style={[styles.ktasChipNum, { color: selected ? '#111827' : theme.text }]}>
                          {level}
                        </Text>
                        <Text style={[styles.ktasChipName, { color: selected ? '#111827' : theme.subText }]}>
                          {name}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>

                {/* 위험도: NEWS2 점수표 (AI 판단 아님). 측정한 항목만 칸으로, 빠진 항목은 한 줄로 */}
                <View style={styles.riskRow}>
                  <View style={[styles.riskDot, { backgroundColor: RISK_COLOR[aiResult.risk.risk] }]} />
                  <Text style={[styles.riskText, { color: theme.text }]}>
                    위험도{' '}
                    <Text style={{ color: RISK_COLOR[aiResult.risk.risk] }}>
                      {RISK_LABEL[aiResult.risk.risk]}
                      {aiResult.risk.complete ? '' : ' 이상'}
                    </Text>
                  </Text>
                  <Text style={[styles.riskSub, { color: theme.subText }]}>
                    NEWS2 {aiResult.risk.complete ? '' : '최소 '}
                    {aiResult.risk.sum}점
                  </Text>
                </View>
                <View style={[styles.facilityChipRow, { marginBottom: 6 }]}>
                  {aiResult.risk.params
                    .filter((p) => p.score != null || p.key === 'oxygen')
                    .map((p) => (
                      <TouchableOpacity
                        key={p.key}
                        // 산소 투여는 말로 잘 안 하므로 대원이 눌러서 정한다. 다른 칸은 표시만
                        disabled={p.key !== 'oxygen'}
                        onPress={() => {
                          const items = voiceRef.current?.items;
                          if (!items) return;
                          items.oxygen = items.oxygen !== true; // 모름 → 투여 → 없음 → 투여 …
                          setAiResult({ ...aiResult, risk: news2(items) });
                          Haptics.selectionAsync();
                        }}
                        accessibilityRole={p.key === 'oxygen' ? 'button' : undefined}
                        accessibilityHint={p.key === 'oxygen' ? '눌러서 산소 투여 여부를 바꿉니다' : undefined}
                        accessibilityLabel={`${p.label} ${p.value ?? '모름'}${p.score != null ? `, ${p.score}점` : ''}`}
                        style={[
                          styles.vitalChip,
                          {
                            backgroundColor: theme.cardElevated,
                            borderColor: p.score == null ? theme.border : SCORE_COLOR[p.score],
                          },
                        ]}
                      >
                        <Text style={[styles.vitalChipLabel, { color: theme.subText }]}>
                          {p.label}
                          {p.score != null ? ` ${p.score}점` : ''}
                        </Text>
                        <Text
                          style={[
                            styles.vitalChipValue,
                            { color: p.score == null ? theme.subText : SCORE_COLOR[p.score] },
                          ]}
                        >
                          {p.value ?? '눌러 입력'}
                        </Text>
                      </TouchableOpacity>
                    ))}
                </View>
                {aiResult.risk.measured < 7 && (
                  <Text style={[styles.missingText, { color: theme.subText }]}>
                    미측정:{' '}
                    {aiResult.risk.params
                      .filter((p) => p.score == null && p.key !== 'oxygen')
                      .map((p) => p.label)
                      .join(' · ')}
                  </Text>
                )}

                {aiResult.requiredFacilities.length > 0 && (
                  <>
                    <Text style={[styles.facilityHeading, { color: theme.subText, marginTop: 14 }]}>
                      더 말해 주면 좋은 것
                    </Text>
                    {aiResult.requiredFacilities.map((q) => (
                      <Text key={q} style={[styles.askText, { color: theme.text }]}>
                        · {q}
                      </Text>
                    ))}
                  </>
                )}

                {aiResult.transcript ? (
                  <View
                    style={[
                      styles.transcriptDividerSection,
                      { borderTopColor: isNightMode ? '#22252A' : '#E5E7EB' },
                    ]}
                  >
                    <Text style={[styles.confirmedTranscript, { color: theme.subText }]}>
                      {aiResult.transcript}
                    </Text>
                  </View>
                ) : null}
              </ScrollView>
            </View>

            <TouchableOpacity
              style={[
                styles.reRecordBtn,
                { backgroundColor: theme.card, borderColor: theme.border },
              ]}
              onPress={() => setAiResult(null)}
            >
              <Text style={[styles.reRecordBtnText, { color: theme.text }]}>↻ 다시 말하기</Text>
            </TouchableOpacity>

            <View
              style={[
                styles.slideCallTrack,
                { backgroundColor: theme.card, borderColor: theme.border },
              ]}
              onLayout={(e) => setCallSliderW(e.nativeEvent.layout.width - 12)}
            >
              <Text style={[styles.slideCallLabel, { color: theme.text }]}>
                밀어서 {aiResult.condition} 호출
              </Text>
              <Animated.View
                {...startCallPanResponder.panHandlers}
                style={[
                  styles.slideCallThumb,
                  { transform: [{ translateX: callSlideAnim }] },
                ]}
              >
                <Text style={styles.slideThumbArrow}>》</Text>
              </Animated.View>
            </View>
          </View>
        )}
      </SafeAreaView>
    );
  }

  if (step === 2) {
    const acceptedList = hospitals.filter((h) => h.status === '수락');
    const waitingList = hospitals.filter((h) => h.status !== '수락' && h.status !== '거절');
    const rejectedList = hospitals.filter((h) => h.status === '거절');

    const sortedHospitals = [...acceptedList, ...waitingList, ...rejectedList];

    return (
      <SafeAreaView style={[styles.container, { backgroundColor: theme.bg }]}>
        <StatusBar barStyle={isNightMode ? 'light-content' : 'dark-content'} />
        {renderStepHeader('병원 호출', 2)}

        <Text style={[styles.step2Caption, { color: theme.text }]}>
          {aiResult?.condition || '중독·약물'} · 병원 {hospitals.length}곳 동시 호출
        </Text>

        <View style={styles.bigTimerRow}>
          <Text style={[styles.hugeTimerText, { color: theme.text }]}>
            {formatTime(callSeconds)}
          </Text>
          <Text style={[styles.timerUnitLabel, { color: theme.subText }]}>경과</Text>
        </View>

        <View style={styles.statBoxRow}>
          <View style={[styles.statCard, { borderColor: '#22C55E', backgroundColor: theme.card }]}>
            <Text style={[styles.statCardHeader, { color: '#22C55E' }]}>● 수락</Text>
            <Text style={[styles.statCardNumber, { color: theme.text }]}>
              {acceptedList.length}
            </Text>
          </View>

          <View style={[styles.statCard, { borderColor: '#EAB308', backgroundColor: theme.card }]}>
            <Text style={[styles.statCardHeader, { color: '#EAB308' }]}>◆ 대기</Text>
            <Text style={[styles.statCardNumber, { color: theme.text }]}>
              {waitingList.length}
            </Text>
          </View>

          <View
            style={[styles.statCard, { borderColor: theme.border, backgroundColor: theme.card }]}
          >
            <Text style={[styles.statCardHeader, { color: theme.subText }]}>■ 거절</Text>
            <Text style={[styles.statCardNumber, { color: theme.text }]}>
              {rejectedList.length}
            </Text>
          </View>
        </View>

        <ScrollView style={{ flex: 1, marginVertical: 14 }} showsVerticalScrollIndicator={false}>
          {sortedHospitals.map((h) => {
            const isAccepted = h.status === '수락';
            const isRejected = h.status === '거절';
            return (
              <View
                key={h.id}
                style={[
                  styles.hospitalStatusRow,
                  {
                    backgroundColor: theme.card,
                    borderColor: isAccepted ? '#22C55E' : theme.border,
                    opacity: isRejected ? 0.55 : 1,
                  },
                ]}
              >
                <View style={styles.hospitalRowLeft}>
                  <Text
                    style={[
                      styles.statusShapeIcon,
                      {
                        color: isAccepted ? '#22C55E' : isRejected ? theme.subText : '#EAB308',
                      },
                    ]}
                  >
                    {isAccepted ? '●' : isRejected ? '■' : '◆'}
                  </Text>
                  <Text
                    style={[styles.hospitalRowName, { color: theme.text }]}
                    numberOfLines={1}
                  >
                    {h.name}
                  </Text>
                </View>

                <View style={styles.hospitalRowRight}>
                  <Text style={[styles.hospitalRowDist, { color: theme.subText }]}>
                    {h.distance}km
                  </Text>
                  <Text
                    style={[
                      styles.hospitalRowBadge,
                      {
                        color: isAccepted ? '#22C55E' : isRejected ? theme.subText : '#EAB308',
                      },
                    ]}
                  >
                    {h.status}
                  </Text>
                </View>
              </View>
            );
          })}
        </ScrollView>

        <TouchableOpacity
          style={[
            styles.step2GreenBtn,
            { backgroundColor: acceptedList.length > 0 ? '#22C55E' : theme.card },
          ]}
          disabled={acceptedList.length === 0}
          onPress={() => setStep(3)}
        >
          <Text
            style={[
              styles.step2GreenBtnText,
              { color: acceptedList.length > 0 ? '#052E16' : theme.subText },
            ]}
          >
            {acceptedList.length > 0
              ? `수락 병원 ${acceptedList.length}곳 보기 →`
              : '수락 병원을 기다리는 중...'}
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          activeOpacity={0.9}
          style={[styles.step2CancelBtn, { borderColor: isCancelling ? '#E11D48' : theme.border }]}
          onPressIn={handleCancelHoldStart}
          onPressOut={handleCancelHoldEnd}
        >
          {isCancelling && (
            <Animated.View
              style={[
                styles.modalDangerFill,
                { width: cancelHoldAnim.interpolate({ inputRange: [0, 1], outputRange: ['0%', '100%'] }) },
              ]}
            />
          )}
          <Text style={[styles.step2CancelText, { color: isCancelling ? '#FFFFFF' : theme.text }]}>
            {isCancelling ? '취소 중... 끝까지 누르세요' : '전체 호출 취소 (1.5초 길게 누르기)'}
          </Text>
        </TouchableOpacity>
      </SafeAreaView>
    );
  }

  if (step === 3) {
    const acceptedSorted = hospitals
      .filter((h) => h.status === '수락')
      .sort((a, b) => a.etaMin - b.etaMin);

    const isOverdue = waitSeconds >= 45;

    return (
      <SafeAreaView style={[styles.container, { backgroundColor: theme.bg }]}>
        <StatusBar barStyle={isNightMode ? 'light-content' : 'dark-content'} />
        {renderStepHeader('병원 선택', 3)}

        <View
          style={[
            styles.waitBanner,
            { backgroundColor: isOverdue ? '#E11D48' : '#FACC15' },
          ]}
        >
          <Text
            style={[
              styles.waitBannerText,
              { color: isOverdue ? '#FFFFFF' : '#0B0C0E' },
            ]}
          >
            {isOverdue
              ? `▲ 대기 시간 초과 · 바로 선택하세요`
              : `● 병원 ${acceptedSorted.length}곳이 대기 중`}
          </Text>
          <Text
            style={[
              styles.waitBannerTimer,
              { color: isOverdue ? '#FFFFFF' : '#0B0C0E' },
            ]}
          >
            {formatTime(waitSeconds)}
          </Text>
        </View>

        <View style={{ flex: 1, gap: 14 }}>
          {acceptedSorted.map((h, index) => {
            const isFirst = index === 0;
            const isPressing = pressingId === h.id;
            const gaugeWidth = holdAnim.interpolate({
              inputRange: [0, 1],
              outputRange: ['0%', '100%'],
            });

            return (
              <TouchableOpacity
                key={h.id}
                activeOpacity={0.95}
                onPressIn={() => handleHoldStart(h)}
                onPressOut={handleHoldEnd}
                style={[
                  isFirst ? styles.firstRankCard : styles.otherRankCard,
                  {
                    backgroundColor: theme.card,
                    borderColor: isFirst ? '#22C55E' : theme.border,
                  },
                ]}
              >
                {isFirst ? (
                  <>
                    <View style={styles.firstBadge}>
                      <Text style={styles.firstBadgeText}>1순위 · 가장 빠름</Text>
                    </View>
                    <Text style={[styles.firstHospitalName, { color: theme.text }]}>
                      {h.name}
                    </Text>
                    {h.acceptor ? (
                      <View style={styles.acceptorBox} accessibilityLabel={`수락자 ${h.acceptor}, 음성 인식 그대로`}>
                        <Text style={styles.acceptorLabel}>수락자 · 들은 그대로</Text>
                        <Text style={styles.acceptorText} numberOfLines={2}>
                          {h.acceptor}
                        </Text>
                      </View>
                    ) : null}

                    <View style={styles.firstEtaBlock}>
                      <Text style={[styles.firstEtaHuge, { color: theme.text }]}>
                        {h.etaMin}
                      </Text>
                      <Text style={[styles.firstEtaUnit, { color: theme.text }]}>분</Text>
                      <Text style={[styles.firstDistText, { color: theme.subText }]}>
                        {h.distance}km
                      </Text>
                    </View>

                    <View>
                      <Text style={[styles.holdGuideLabel, { color: theme.text }]}>
                        ✋ 길게 눌러 연결
                      </Text>
                      <View
                        style={[
                          styles.holdGaugeTrack,
                          { backgroundColor: isNightMode ? '#1F2229' : '#E5E7EB' },
                        ]}
                      >
                        {isPressing && (
                          <Animated.View
                            style={[styles.holdGaugeFill, { width: gaugeWidth }]}
                          />
                        )}
                      </View>
                    </View>
                  </>
                ) : (
                  <>
                    <View style={styles.secondTopRow}>
                      <View
                        style={[
                          styles.secondBadge,
                          { backgroundColor: theme.cardElevated, borderColor: theme.border },
                        ]}
                      >
                        <Text style={[styles.secondBadgeText, { color: theme.subText }]}>
                          {index + 1}순위
                        </Text>
                      </View>
                      <Text style={[styles.secondHospitalName, { color: theme.text }]}>
                        {h.name}
                      </Text>
                      {h.acceptor ? (
                        <View style={styles.acceptorBox} accessibilityLabel={`수락자 ${h.acceptor}, 음성 인식 그대로`}>
                          <Text style={styles.acceptorLabel}>수락자 · 들은 그대로</Text>
                          <Text style={styles.acceptorText} numberOfLines={2}>
                            {h.acceptor}
                          </Text>
                        </View>
                      ) : null}
                    </View>

                    <View style={styles.secondBottomRow}>
                      <View style={{ flexDirection: 'row', alignItems: 'baseline' }}>
                        <Text style={[styles.secondEtaNum, { color: theme.text }]}>
                          {h.etaMin}
                        </Text>
                        <Text style={[styles.secondEtaUnit, { color: theme.text }]}>분</Text>
                        <Text style={[styles.secondDistText, { color: theme.subText }]}>
                          {h.distance}km
                        </Text>
                      </View>
                      <Text style={[styles.holdGuideLabel, { color: theme.text }]}>
                        ✋ 길게 눌러 연결
                      </Text>
                    </View>

                    <View
                      style={[
                        styles.holdGaugeTrack,
                        { backgroundColor: isNightMode ? '#1F2229' : '#E5E7EB', marginTop: 10 },
                      ]}
                    >
                      {isPressing && (
                        <Animated.View
                          style={[styles.holdGaugeFill, { width: gaugeWidth }]}
                        />
                      )}
                    </View>
                  </>
                )}
              </TouchableOpacity>
            );
          })}
        </View>

        <Text style={[styles.step3FooterText, { color: theme.subText }]}>
          {aiResult?.condition || '중독·약물'} · 선택하면 나머지 병원 호출은 자동 취소
        </Text>
      </SafeAreaView>
    );
  }

  if (step === 3.5 && selectedHospital) {
    const canceledCount = Math.max(
      1,
      hospitals.filter((h) => h.status === '수락' && h.id !== selectedHospital.id).length
    );

    return (
      <SafeAreaView style={[styles.container, { backgroundColor: theme.bg }]}>
        <StatusBar barStyle={isNightMode ? 'light-content' : 'dark-content'} />
        {renderStepHeader('병원 선택', 3)}

        <View style={styles.connectingCenter}>
          <View style={styles.greenCallCircle}>
            <Text style={{ fontSize: 44 }}>📞</Text>
          </View>
          <Text style={[styles.connectingHospitalTitle, { color: theme.text }]}>
            {selectedHospital.name}
          </Text>
          <Text style={styles.connectingSubTitle}>직통 연결 중</Text>
          {selectedHospital.acceptor ? (
            <View style={styles.acceptorBox} accessibilityLabel={`수락자 ${selectedHospital.acceptor}, 음성 인식 그대로`}>
              <Text style={styles.acceptorLabel}>수락자 · 들은 그대로</Text>
              <Text style={styles.acceptorText} numberOfLines={2}>
                {selectedHospital.acceptor}
              </Text>
            </View>
          ) : null}
          <Text style={[styles.connectingCancelInfo, { color: theme.subText }]}>
            ■ 나머지 {canceledCount}곳 호출 취소됨
          </Text>
        </View>
      </SafeAreaView>
    );
  }

  const progressRatio =
    totalEtaSec > 0 ? Math.min(1, Math.max(0, (totalEtaSec - arrivalSec) / totalEtaSec)) : 0;

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: theme.bg }]}>
      <StatusBar barStyle={isNightMode ? 'light-content' : 'dark-content'} />
      {renderStepHeader('이송', 4)}

      <View style={styles.confirmedGreenBanner}>
        <Text style={{ fontSize: 24, marginRight: 12 }}>🏥</Text>
        <View>
          <Text style={styles.confirmedBannerTitle}>
            {selectedHospital?.name || '경상국립대학교병원'}
          </Text>
          <Text style={styles.confirmedBannerSub}>
            {aiResult?.condition || '중독·약물'} · 수용 확정
          </Text>
        </View>
      </View>

      <View style={styles.etaMainArea}>
        <Text style={[styles.etaTitleLabel, { color: theme.subText }]}>도착까지</Text>
        <Text style={[styles.etaHugeClock, { color: theme.text }]}>
          {Math.floor(arrivalSec / 60)}:{String(arrivalSec % 60).padStart(2, '0')}
        </Text>
        <Text style={[styles.etaRemainDist, { color: theme.text }]}>
          {selectedHospital?.distance || '2.7'} km 남음
        </Text>

        <View style={styles.routeProgressWrapper}>
          <View
            style={[
              styles.routeTrackBar,
              { backgroundColor: isNightMode ? '#262930' : '#E5E7EB' },
            ]}
          >
            <View
              style={[styles.routeTrackFilled, { width: `${progressRatio * 100}%` }]}
            />
          </View>

          <View
            style={[
              styles.ambulanceMarker,
              {
                left: `${Math.min(88, progressRatio * 88)}%`,
                backgroundColor: isNightMode ? '#FFFFFF' : '#111827',
              },
            ]}
          >
            <Text style={{ fontSize: 16 }}>🚑</Text>
          </View>

          <View style={styles.hospitalEndMarker}>
            <Text style={{ fontSize: 16 }}>🏥</Text>
          </View>
        </View>

        <View style={styles.routeEndLabels}>
          <Text style={[styles.routeEndText, { color: theme.subText }]}>현장</Text>
          <Text style={[styles.routeEndText, { color: theme.subText }]}>병원</Text>
        </View>
      </View>

      <View
        style={[
          styles.bottomCallBox,
          { borderTopColor: isNightMode ? '#22252A' : '#E5E7EB' },
        ]}
      >
        <View style={styles.callStatusTopRow}>
          <Text style={styles.inCallLiveText}>● 병원 직통 통화 중</Text>
          <Text style={[styles.inCallDurationText, { color: theme.text }]}>
            {formatTime(callDurationSec)}
          </Text>
        </View>

        <View style={styles.micSpeakerRow}>
          <TouchableOpacity
            style={[
              styles.deviceToggleBtn,
              { backgroundColor: theme.card, borderColor: theme.border },
              !isMicOn && { opacity: 0.55 },
            ]}
            onPress={() => setIsMicOn(!isMicOn)}
          >
            <Text style={[styles.deviceToggleText, { color: theme.text }]}>
              {isMicOn ? '🎙️ 마이크 켜짐' : '🔇 내 마이크 꺼짐'}
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[
              styles.deviceToggleBtn,
              { backgroundColor: theme.card, borderColor: theme.border },
              !isSpeakerOn && { opacity: 0.55 },
            ]}
            onPress={() => setIsSpeakerOn(!isSpeakerOn)}
          >
            <Text style={[styles.deviceToggleText, { color: theme.text }]}>
              {isSpeakerOn ? '🔊 스피커 켜짐' : '🔈 스피커 꺼짐'}
            </Text>
          </TouchableOpacity>
        </View>

        <View
          style={[
            styles.slideCallTrack,
            { backgroundColor: theme.card, borderColor: theme.border, marginBottom: 12 },
          ]}
          onLayout={(e) => setEndCallSliderW(e.nativeEvent.layout.width - 12)}
        >
          <Text style={[styles.slideCallLabel, { color: theme.text }]}>밀어서 통화 종료</Text>
          <Animated.View
            {...endCallPanResponder.panHandlers}
            style={[
              styles.slideEndCallThumb,
              { transform: [{ translateX: endCallSlideAnim }] },
            ]}
          >
            <Text style={styles.slideThumbArrow}>》</Text>
          </Animated.View>
        </View>

        <TouchableOpacity
          style={[
            styles.finishMissionOutlineBtn,
            { backgroundColor: theme.card, borderColor: theme.border },
          ]}
          onPress={() => setShowEndModal(true)}
        >
          <Text style={[styles.finishMissionOutlineText, { color: theme.text }]}>
            이송 완료 · 출동 종료
          </Text>
        </TouchableOpacity>
      </View>

      <Modal visible={showEndModal} transparent animationType="fade">
        <View style={styles.modalOverlay}>
          <View style={styles.bottomSheetCard}>
            <Text style={styles.modalWarningTitle}>▲ 출동을 종료할까요?</Text>
            <Text style={styles.modalWarningDesc}>
              통화와 경로 안내가 끝나고, 이번 출동 기록이 닫힙니다.{' '}
              <Text style={{ fontWeight: 'bold', color: '#FFFFFF' }}>되돌릴 수 없습니다.</Text>
            </Text>

            <TouchableOpacity
              activeOpacity={0.9}
              onPressIn={handleMissionHoldStart}
              onPressOut={handleMissionHoldEnd}
              style={styles.modalDangerHoldBtn}
            >
              {isEndingMission && (
                <Animated.View
                  style={[
                    styles.modalDangerFill,
                    {
                      width: missionHoldAnim.interpolate({
                        inputRange: [0, 1],
                        outputRange: ['0%', '100%'],
                      }),
                    },
                  ]}
                />
              )}
              <Text style={styles.modalDangerHoldText}>
                {isEndingMission ? '종료 중... 끝까지 누르세요' : '1.5초 길게 눌러 종료'}
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={styles.modalCancelWhiteBtn}
              onPress={() => setShowEndModal(false)}
            >
              <Text style={styles.modalCancelWhiteText}>취소 · 이송 계속</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    paddingHorizontal: 20,
    paddingTop: 10,
    paddingBottom: BottomTabInset + 12,
  },
  topNav: { marginBottom: 14 },
  topNavRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 8,
  },
  topNavTitle: { fontSize: 18, fontWeight: 'bold' },
  topNavStep: { fontSize: 14, fontWeight: '600' },
  progressBarRow: { flexDirection: 'row', gap: 6 },
  progressSegment: { flex: 1, height: 4, borderRadius: 2 },

  teamHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 16,
  },
  teamLeft: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  badge119: {
    width: 44,
    height: 44,
    borderRadius: 10,
    backgroundColor: '#E11D48',
    justifyContent: 'center',
    alignItems: 'center',
  },
  badge119Text: { color: '#FFFFFF', fontSize: 16, fontWeight: '900' },
  teamName: { fontSize: 16, fontWeight: 'bold' },
  memberName: { fontSize: 13, marginTop: 2 },
  nightToggleBtn: {
    height: 56,
    paddingHorizontal: 16,
    borderRadius: 12,
    borderWidth: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  nightToggleText: { fontSize: 14, fontWeight: 'bold' },

  voiceIdleWrapper: { flex: 1, justifyContent: 'space-between' },
  voiceGuideBlock: { alignItems: 'center', marginTop: 12 },
  voiceTitle: { fontSize: 22, fontWeight: 'bold', marginBottom: 8 },
  voiceSub: { fontSize: 14, marginBottom: 4 },
  voiceExample: { fontSize: 13 },
  bigMicArea: { alignItems: 'center', justifyContent: 'center', marginVertical: 10 },
  bigMicCircle: {
    width: 216,
    height: 216,
    borderRadius: 108,
    justifyContent: 'center',
    alignItems: 'center',
  },
  bigMicEmoji: { fontSize: 42, marginBottom: 10 },
  bigMicLabel: { fontSize: 19, fontWeight: '900' },
  dotWaveRow: {
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    gap: 6,
    height: 46, // 막대가 커져도 아래 화면이 밀리지 않게
    marginVertical: 8,
  },
  dotWaveItem: { width: 5, height: 5, borderRadius: 2.5 },
  bottomSpeechBox: {
    minHeight: 68,
    borderRadius: 14,
    borderWidth: 1,
    paddingHorizontal: 18,
    justifyContent: 'center',
  },
  bottomSpeechText: { fontSize: 14 },

  resultWrapper: { flex: 1, justifyContent: 'space-between', gap: 14 },
  aiResultCard: {
    flex: 1,
    borderRadius: 16,
    borderWidth: 2,
    borderColor: '#EAB308',
    padding: 20,
    justifyContent: 'space-between',
  },
  ktasChip: {
    flex: 1,
    minHeight: 48,
    borderWidth: 1,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  ktasChipNum: { fontSize: 18, fontWeight: '900' },
  vitalChip: { borderWidth: 2, borderRadius: 8, paddingHorizontal: 8, paddingVertical: 4, minWidth: 64 },
  vitalChipLabel: { fontSize: 11 },
  acceptorBox: {
    marginTop: 10,
    alignSelf: 'flex-start',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#22C55E',
    backgroundColor: 'rgba(34,197,94,0.14)',
  },
  acceptorLabel: { color: '#22C55E', fontSize: 12, fontWeight: '600' },
  acceptorText: { color: '#22C55E', fontSize: 18, fontWeight: 'bold', marginTop: 2 },
  riskRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 10 },
  riskDot: { width: 12, height: 12, borderRadius: 6 },
  riskText: { fontSize: 18, fontWeight: 'bold' },
  riskSub: { fontSize: 13 },
  missingText: { fontSize: 12, marginTop: 2 },
  askText: { fontSize: 15, lineHeight: 22 },
  vitalChipValue: { fontSize: 15, fontWeight: 'bold' },
  ktasChipName: { fontSize: 11, fontWeight: '600' },
  conditionHugeText: { fontSize: 34, fontWeight: '900', marginBottom: 16 },
  facilityHeading: { fontSize: 13, marginBottom: 10 },
  facilityChipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  facilityChip: {
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  facilityChipText: { fontSize: 15, fontWeight: 'bold' },
  transcriptDividerSection: { borderTopWidth: 1, paddingTop: 14, marginTop: 16 },
  confirmedTranscript: { fontSize: 16, fontWeight: '600', lineHeight: 24 },
  reRecordBtn: {
    height: 64,
    borderRadius: 14,
    borderWidth: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  reRecordBtnText: { fontSize: 16, fontWeight: 'bold' },

  slideCallTrack: {
    height: 76,
    borderRadius: 14,
    borderWidth: 1,
    justifyContent: 'center',
    paddingHorizontal: 6,
    position: 'relative',
  },
  slideCallLabel: {
    textAlign: 'center',
    fontSize: 16,
    fontWeight: 'bold',
    marginLeft: 32,
  },
  slideCallThumb: {
    position: 'absolute',
    left: 6,
    width: 62,
    height: 62,
    borderRadius: 10,
    backgroundColor: '#E11D48',
    justifyContent: 'center',
    alignItems: 'center',
    zIndex: 2,
  },
  slideEndCallThumb: {
    position: 'absolute',
    left: 6,
    width: 58,
    height: 62,
    borderRadius: 10,
    backgroundColor: '#E11D48',
    justifyContent: 'center',
    alignItems: 'center',
    zIndex: 2,
  },
  slideThumbArrow: { color: '#FFFFFF', fontSize: 20, fontWeight: 'bold' },

  step2Caption: { fontSize: 14, fontWeight: '600', marginBottom: 4 },
  bigTimerRow: { flexDirection: 'row', alignItems: 'baseline', marginBottom: 12 },
  hugeTimerText: { fontSize: 64, fontWeight: '300', letterSpacing: 2 },
  timerUnitLabel: { fontSize: 16, marginLeft: 8 },
  statBoxRow: { flexDirection: 'row', gap: 10 },
  statCard: {
    flex: 1,
    borderWidth: 1.5,
    borderRadius: 14,
    padding: 14,
  },
  statCardHeader: { fontSize: 13, fontWeight: 'bold', marginBottom: 6 },
  statCardNumber: { fontSize: 36, fontWeight: 'bold' },
  hospitalStatusRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 16,
    borderRadius: 12,
    borderWidth: 1.5,
    marginBottom: 10,
  },
  hospitalRowLeft: { flexDirection: 'row', alignItems: 'center', flex: 1, marginRight: 8 },
  statusShapeIcon: { fontSize: 16, marginRight: 12 },
  hospitalRowName: { fontSize: 16, fontWeight: 'bold' },
  hospitalRowRight: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  hospitalRowDist: { fontSize: 13 },
  hospitalRowBadge: { fontSize: 14, fontWeight: 'bold' },
  step2GreenBtn: {
    height: 76,
    borderRadius: 14,
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 10,
  },
  step2GreenBtnText: { fontSize: 18, fontWeight: '900' },
  step2CancelBtn: {
    height: 60,
    borderRadius: 14,
    borderWidth: 1,
    justifyContent: 'center',
    alignItems: 'center',
    overflow: 'hidden',
  },
  step2CancelText: { fontSize: 15, fontWeight: 'bold', zIndex: 1 },

  waitBanner: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderRadius: 10,
    marginBottom: 14,
  },
  waitBannerText: { fontSize: 15, fontWeight: '900' },
  waitBannerTimer: { fontSize: 16, fontWeight: '900' },
  firstRankCard: {
    flex: 1.35,
    borderRadius: 18,
    borderWidth: 2,
    padding: 20,
    justifyContent: 'space-between',
  },
  firstBadge: {
    alignSelf: 'flex-start',
    backgroundColor: '#22C55E',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 8,
  },
  firstBadgeText: { color: '#052E16', fontSize: 13, fontWeight: '900' },
  firstHospitalName: { fontSize: 24, fontWeight: '900', marginTop: 6 },
  firstEtaBlock: { flexDirection: 'row', alignItems: 'baseline' },
  firstEtaHuge: { fontSize: 68, fontWeight: 'bold', lineHeight: 74 },
  firstEtaUnit: { fontSize: 22, fontWeight: 'bold', marginLeft: 4, marginRight: 16 },
  firstDistText: { fontSize: 18 },
  otherRankCard: {
    flex: 0.75,
    borderRadius: 18,
    borderWidth: 1.5,
    padding: 18,
    justifyContent: 'space-between',
  },
  secondTopRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  secondBadge: {
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
  },
  secondBadgeText: { fontSize: 13, fontWeight: 'bold' },
  secondHospitalName: { fontSize: 20, fontWeight: 'bold' },
  secondBottomRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'baseline',
  },
  secondEtaNum: { fontSize: 38, fontWeight: 'bold' },
  secondEtaUnit: { fontSize: 16, fontWeight: 'bold', marginLeft: 3, marginRight: 10 },
  secondDistText: { fontSize: 15 },
  holdGuideLabel: { fontSize: 14, fontWeight: 'bold', marginBottom: 8 },
  holdGaugeTrack: {
    height: 8,
    borderRadius: 4,
    overflow: 'hidden',
  },
  holdGaugeFill: {
    height: '100%',
    backgroundColor: '#22C55E',
  },
  step3FooterText: { fontSize: 13, textAlign: 'center', marginTop: 10 },

  connectingCenter: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  greenCallCircle: {
    width: 112,
    height: 112,
    borderRadius: 56,
    backgroundColor: '#22C55E',
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 24,
  },
  connectingHospitalTitle: { fontSize: 26, fontWeight: '900', marginBottom: 8 },
  connectingSubTitle: { color: '#22C55E', fontSize: 18, fontWeight: 'bold', marginBottom: 16 },
  connectingCancelInfo: { fontSize: 14 },

  confirmedGreenBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#22C55E',
    padding: 16,
    borderRadius: 12,
    marginBottom: 20,
  },
  confirmedBannerTitle: { color: '#052E16', fontSize: 18, fontWeight: '900' },
  confirmedBannerSub: { color: '#052E16', fontSize: 13, fontWeight: '700', marginTop: 2 },
  etaMainArea: { flex: 1 },
  etaTitleLabel: { fontSize: 15, marginBottom: 4 },
  etaHugeClock: { fontSize: 78, fontWeight: '300', lineHeight: 86 },
  etaRemainDist: { fontSize: 20, fontWeight: 'bold', marginBottom: 28 },
  routeProgressWrapper: {
    height: 40,
    justifyContent: 'center',
    position: 'relative',
    marginBottom: 8,
  },
  routeTrackBar: {
    height: 6,
    borderRadius: 3,
    overflow: 'hidden',
    marginHorizontal: 18,
  },
  routeTrackFilled: {
    height: '100%',
    backgroundColor: '#22C55E',
  },
  ambulanceMarker: {
    position: 'absolute',
    width: 38,
    height: 38,
    borderRadius: 19,
    justifyContent: 'center',
    alignItems: 'center',
    zIndex: 2,
  },
  hospitalEndMarker: {
    position: 'absolute',
    right: 0,
    width: 38,
    height: 38,
    borderRadius: 10,
    backgroundColor: '#22C55E',
    justifyContent: 'center',
    alignItems: 'center',
  },
  routeEndLabels: { flexDirection: 'row', justifyContent: 'space-between' },
  routeEndText: { fontSize: 13 },

  bottomCallBox: { borderTopWidth: 1, paddingTop: 14 },
  callStatusTopRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginBottom: 12,
  },
  inCallLiveText: { color: '#22C55E', fontSize: 14, fontWeight: 'bold' },
  inCallDurationText: { fontSize: 14, fontWeight: '600' },
  micSpeakerRow: { flexDirection: 'row', gap: 10, marginBottom: 12 },
  deviceToggleBtn: {
    flex: 1,
    height: 68,
    borderRadius: 12,
    borderWidth: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  deviceToggleText: { fontSize: 14, fontWeight: 'bold' },
  finishMissionOutlineBtn: {
    height: 60,
    borderRadius: 12,
    borderWidth: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  finishMissionOutlineText: { fontSize: 15, fontWeight: 'bold' },

  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.75)',
    justifyContent: 'flex-end',
  },
  bottomSheetCard: {
    backgroundColor: '#111215',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    borderTopWidth: 2,
    borderColor: '#E11D48',
    padding: 24,
    paddingBottom: 36,
  },
  modalWarningTitle: { color: '#FFFFFF', fontSize: 20, fontWeight: '900', marginBottom: 10 },
  modalWarningDesc: { color: '#D1D5DB', fontSize: 14, lineHeight: 22, marginBottom: 22 },
  modalDangerHoldBtn: {
    height: 64,
    borderRadius: 14,
    borderWidth: 2,
    borderColor: '#E11D48',
    backgroundColor: '#1A1114',
    justifyContent: 'center',
    alignItems: 'center',
    overflow: 'hidden',
    marginBottom: 12,
    position: 'relative',
  },
  modalDangerFill: {
    position: 'absolute',
    left: 0,
    top: 0,
    bottom: 0,
    backgroundColor: '#E11D48',
  },
  modalDangerHoldText: { color: '#FFFFFF', fontSize: 16, fontWeight: 'bold', zIndex: 1 },
  modalCancelWhiteBtn: {
    height: 64,
    borderRadius: 14,
    backgroundColor: '#FFFFFF',
    justifyContent: 'center',
    alignItems: 'center',
  },
  modalCancelWhiteText: { color: '#000000', fontSize: 17, fontWeight: '900' },
});