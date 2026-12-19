import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  AppState,
  Keyboard,
  Linking,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import * as Location from 'expo-location';
import * as Notifications from 'expo-notifications';
import { resolveDestination } from './src/services/goongMaps';
import { getRoute } from './src/services/routing';
import {
  MANEUVER_INFO,
  MAX_REROUTES_PER_TRIP,
  NavigationSession,
  PROVIDER_LABEL,
  RouteProvider,
  createSession,
  loadProvider,
  loadSession,
  saveProvider,
} from './src/services/navigationState';
import {
  isTracking,
  manualReroute,
  restoreNavigation,
  startNavigation,
  stopNavigation,
} from './src/services/navigationTask';

function formatDistance(m: number | null | undefined): string {
  if (m === null || m === undefined || !Number.isFinite(m)) return '--';
  return m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(1)} km`;
}

function openSettingsAlert(title: string, message: string) {
  Alert.alert(title, message, [
    { text: 'Để sau', style: 'cancel' },
    { text: 'Mở Cài đặt', onPress: () => Linking.openSettings() },
  ]);
}

async function ensurePermissions(): Promise<boolean> {
  const notif = await Notifications.requestPermissionsAsync({
    ios: { allowAlert: true, allowSound: true, allowBadge: false },
  });
  if (!notif.granted) {
    openSettingsAlert(
      'Cần quyền thông báo',
      'Bật Thông báo cho ứng dụng để đồng hồ nhận được nhắc ngã rẽ.'
    );
    return false;
  }

  const fg = await Location.requestForegroundPermissionsAsync();
  if (fg.status !== 'granted') {
    openSettingsAlert('Cần quyền vị trí', 'Cho phép ứng dụng truy cập vị trí trong Cài đặt.');
    return false;
  }

  let bg = await Location.getBackgroundPermissionsAsync();
  if (bg.status !== 'granted') bg = await Location.requestBackgroundPermissionsAsync();
  const always = bg.status === 'granted' && (bg.ios?.scope ? bg.ios.scope === 'always' : true);
  if (!always) {
    openSettingsAlert(
      'Cần quyền "Luôn luôn"',
      'Vào Cài đặt > HeadlessNav > Vị trí và chọn "Luôn luôn" để GPS chạy khi khóa màn hình.'
    );
    return false;
  }
  return true;
}

function ActionButton(props: {
  label: string;
  onPress: () => void;
  variant?: 'primary' | 'danger' | 'ghost';
  disabled?: boolean;
}) {
  const { label, onPress, variant = 'primary', disabled } = props;
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [
        styles.button,
        variant === 'primary' && styles.buttonPrimary,
        variant === 'danger' && styles.buttonDanger,
        variant === 'ghost' && styles.buttonGhost,
        (disabled || pressed) && styles.buttonDim,
      ]}
    >
      <Text style={[styles.buttonText, variant === 'ghost' && styles.buttonGhostText]}>{label}</Text>
    </Pressable>
  );
}

function Row({ label, value, warn }: { label: string; value: string; warn?: boolean }) {
  return (
    <View style={styles.row}>
      <Text style={styles.rowLabel}>{label}</Text>
      <Text style={[styles.rowValue, warn && styles.rowWarn]} numberOfLines={2}>
        {value}
      </Text>
    </View>
  );
}

function Main() {
  const [input, setInput] = useState('');
  const [session, setSession] = useState<NavigationSession | null>(null);
  const [tracking, setTracking] = useState(false);
  const [provider, setProvider] = useState<RouteProvider>('goong');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const busyRef = useRef(false);

  const refresh = useCallback(async () => {
    const [s, t] = await Promise.all([loadSession(), isTracking()]);
    setSession(s);
    setTracking(t);
  }, []);

  const restore = useCallback(async () => {
    const result = await restoreNavigation();
    if (result.restored) setNotice('Đã khôi phục chuyến đi và bật lại GPS nền.');
    if (result.error) setNotice(`Chưa khôi phục được GPS nền: ${result.error}`);
    await refresh();
  }, [refresh]);

  useEffect(() => {
    loadProvider().then(setProvider);
    restore();
    const timer = setInterval(() => {
      if (!busyRef.current) refresh();
    }, 1500);
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') restore();
    });
    return () => {
      clearInterval(timer);
      sub.remove();
    };
  }, [restore, refresh]);

  const withBusy = async (fn: () => Promise<void>) => {
    busyRef.current = true;
    setBusy(true);
    try {
      await fn();
    } finally {
      busyRef.current = false;
      setBusy(false);
      await refresh();
    }
  };

  const onStart = () =>
    withBusy(async () => {
      Keyboard.dismiss();
      const text = input.trim();
      if (!text) {
        Alert.alert('Thiếu điểm đến', 'Nhập địa chỉ hoặc dán link Google Maps.');
        return;
      }
      try {
        if (!(await ensurePermissions())) return;
        setNotice('Đang lấy vị trí hiện tại...');
        const pos = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Highest });
        const origin = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        setNotice('Đang xác định điểm đến...');
        const dest = await resolveDestination(text);
        setNotice(dest.notice || `Đang tính đường với ${PROVIDER_LABEL[provider]}...`);
        const route = await getRoute(provider, origin, dest);
        const session = createSession({
          origin,
          destination: { lat: dest.lat, lng: dest.lng, label: dest.label },
          steps: route.steps,
          provider,
        });
        await startNavigation(session);
        setNotice(
          `Đã bắt đầu (${PROVIDER_LABEL[provider]}): ${formatDistance(route.distance)}, ${Math.max(1, Math.round(route.duration / 60))} phút. ${dest.notice}`.trim()
        );
      } catch (e) {
        setNotice('');
        Alert.alert('Không thể bắt đầu dẫn đường', e instanceof Error ? e.message : String(e));
      }
    });

  const onStop = () =>
    withBusy(async () => {
      await stopNavigation();
      setNotice('Đã dừng dẫn đường, tắt GPS nền và xóa trạng thái.');
    });

  const onReroute = () =>
    withBusy(async () => {
      try {
        setNotice('Đang tính lại đường...');
        await manualReroute();
        setNotice('Đã tính lại đường từ vị trí hiện tại.');
      } catch (e) {
        setNotice('');
        Alert.alert('Không tính lại được', e instanceof Error ? e.message : String(e));
      }
    });

  const chooseProvider = (p: RouteProvider) => {
    setProvider(p);
    saveProvider(p);
  };

  const running = !!session;
  const activeProvider = session ? session.provider : provider;
  const status = session?.status;
  const nextInfo = status?.nextManeuver ? MANEUVER_INFO[status.nextManeuver] : null;
  const upcoming = session ? session.steps.slice(session.currentStepIndex + 1, session.currentStepIndex + 9) : [];

  return (
    <SafeAreaView style={styles.safe} edges={['top', 'left', 'right']}>
      <StatusBar style="light" />
      <ScrollView contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
        <Text style={styles.title}>Dẫn đường ẩn</Text>

        <View style={styles.hint}>
          <Text style={styles.hintText}>
            Bật quyền vị trí <Text style={styles.bold}>Luôn luôn (Always)</Text> và{' '}
            <Text style={styles.bold}>không vuốt tắt app (Force Quit)</Text> khi đang chạy xe. Khóa màn hình
            hoặc chuyển app khác thì vẫn chạy nền; vuốt tắt hẳn thì iOS dừng theo dõi.
          </Text>
        </View>

        <TextInput
          style={styles.input}
          value={input}
          onChangeText={setInput}
          placeholder="Nhập địa chỉ hoặc dán link Google Maps"
          placeholderTextColor="#6b7280"
          multiline
          autoCorrect={false}
          autoCapitalize="none"
          editable={!running && !busy}
        />

        <View style={styles.segment}>
          {(['goong', 'vietmap'] as RouteProvider[]).map((p) => {
            const selected = activeProvider === p;
            return (
              <Pressable
                key={p}
                disabled={running || busy}
                onPress={() => chooseProvider(p)}
                style={[styles.segmentItem, selected && styles.segmentItemOn, running && styles.buttonDim]}
              >
                <Text style={[styles.segmentText, selected && styles.segmentTextOn]}>
                  Đường: {PROVIDER_LABEL[p]}
                </Text>
              </Pressable>
            );
          })}
        </View>

        <View style={styles.buttons}>
          {running ? (
            <>
              <ActionButton label="Dừng dẫn đường" variant="danger" onPress={onStop} disabled={busy} />
              <ActionButton label="Tính lại đường" variant="ghost" onPress={onReroute} disabled={busy} />
            </>
          ) : (
            <ActionButton label="Bắt đầu dẫn đường" onPress={onStart} disabled={busy} />
          )}
          {busy && <ActivityIndicator color="#60a5fa" style={styles.spinner} />}
        </View>

        {!!notice && <Text style={styles.notice}>{notice}</Text>}

        <View style={styles.card}>
          <Row
            label="Trạng thái"
            value={running ? (tracking ? 'Đang chạy nền' : 'Có chuyến đi, GPS nền chưa bật') : 'Đã dừng'}
            warn={running && !tracking}
          />
          {running && session && (
            <>
              <Row label="Nguồn đường" value={PROVIDER_LABEL[session.provider]} />
              <Row label="Điểm đến" value={session.destination.label} />
              <Row
                label="Ngã rẽ tiếp theo"
                value={nextInfo ? `${nextInfo.icon} ${nextInfo.text}` : 'Đi thẳng tới đích'}
              />
              <Row label="Cách ngã rẽ" value={formatDistance(status?.distanceToTurn)} />
              <Row label="Còn tới đích" value={formatDistance(status?.distanceToDestination)} />
              <Row
                label="Độ chính xác GPS"
                value={status?.accuracy != null ? `±${Math.round(status.accuracy)} m` : '--'}
                warn={status?.accuracy != null && status.accuracy > 35}
              />
              <Row
                label="Tự re-route"
                value={`${session.reRouteCount} / ${MAX_REROUTES_PER_TRIP}`}
                warn={session.reRouteCount >= MAX_REROUTES_PER_TRIP}
              />
              {status?.offRoute && <Row label="Lệch tuyến" value="Đang xác nhận / tính lại" warn />}
              {!!status?.note && <Row label="Ghi chú" value={status.note} />}
            </>
          )}
        </View>

        {running && upcoming.length > 0 && (
          <View style={styles.card}>
            <Text style={styles.cardTitle}>Các bước sắp tới</Text>
            {upcoming.map((step, i) => {
              const info = MANEUVER_INFO[step.maneuver];
              return (
                <View key={`${session!.routeId}-${session!.currentStepIndex + 1 + i}`} style={styles.step}>
                  <Text style={styles.stepIcon}>{info.icon}</Text>
                  <View style={styles.stepBody}>
                    <Text style={styles.stepText} numberOfLines={2}>
                      {step.instruction}
                    </Text>
                    <Text style={styles.stepDist}>{formatDistance(step.distance)}</Text>
                  </View>
                </View>
              );
            })}
          </View>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

export default function App() {
  return (
    <SafeAreaProvider>
      <Main />
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: '#0b1220' },
  container: { padding: 16, paddingBottom: 48, gap: 12 },
  title: { color: '#f9fafb', fontSize: 26, fontWeight: '700' },
  hint: { backgroundColor: '#1f2937', borderRadius: 12, padding: 12 },
  hintText: { color: '#d1d5db', fontSize: 13, lineHeight: 19 },
  bold: { fontWeight: '700', color: '#fbbf24' },
  input: {
    minHeight: 72,
    backgroundColor: '#111827',
    borderColor: '#374151',
    borderWidth: 1,
    borderRadius: 12,
    padding: 12,
    color: '#f9fafb',
    fontSize: 15,
    textAlignVertical: 'top',
  },
  segment: { flexDirection: 'row', backgroundColor: '#111827', borderRadius: 12, padding: 3 },
  segmentItem: { flex: 1, paddingVertical: 9, borderRadius: 10, alignItems: 'center' },
  segmentItemOn: { backgroundColor: '#2563eb' },
  segmentText: { color: '#9ca3af', fontSize: 14, fontWeight: '600' },
  segmentTextOn: { color: '#fff' },
  buttons: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  spinner: { marginLeft: 4 },
  button: { flex: 1, borderRadius: 12, paddingVertical: 14, alignItems: 'center' },
  buttonPrimary: { backgroundColor: '#2563eb' },
  buttonDanger: { backgroundColor: '#dc2626' },
  buttonGhost: { backgroundColor: 'transparent', borderWidth: 1, borderColor: '#4b5563' },
  buttonDim: { opacity: 0.55 },
  buttonText: { color: '#fff', fontSize: 16, fontWeight: '600' },
  buttonGhostText: { color: '#d1d5db' },
  notice: { color: '#93c5fd', fontSize: 13, lineHeight: 18 },
  card: { backgroundColor: '#111827', borderRadius: 12, padding: 14, gap: 8 },
  cardTitle: { color: '#f9fafb', fontWeight: '700', fontSize: 15, marginBottom: 2 },
  row: { flexDirection: 'row', justifyContent: 'space-between', gap: 12 },
  rowLabel: { color: '#9ca3af', fontSize: 14 },
  rowValue: { color: '#f9fafb', fontSize: 14, fontWeight: '600', flexShrink: 1, textAlign: 'right' },
  rowWarn: { color: '#fbbf24' },
  step: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 4 },
  stepIcon: { fontSize: 22, width: 30, textAlign: 'center' },
  stepBody: { flex: 1 },
  stepText: { color: '#e5e7eb', fontSize: 14 },
  stepDist: { color: '#9ca3af', fontSize: 12, marginTop: 2 },
});
