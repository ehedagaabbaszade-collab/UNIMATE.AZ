import { useI18n } from "@unimate/i18n/react";
import { RecordingPresets, requestRecordingPermissionsAsync, setAudioModeAsync, useAudioRecorder, useAudioRecorderState } from "expo-audio";
import { useEffect, useState } from "react";
import { Modal, View } from "react-native";
import { AppText, Button, Notice } from "../../components/ui";
import { useUser } from "../../state/session";
import { useTheme } from "../../theme/ThemeProvider";
import { radii, spacing } from "../../theme/tokens";
import { transcribeRecording } from "./lecture-flow";

// 16 kHz mono 32 kbps AAC: about 4 KB/s, so the 25 MB transcription limit is roughly 100 minutes. Auto-stops just before.
const OPTIONS = { ...RecordingPresets.HIGH_QUALITY, sampleRate: 16000, numberOfChannels: 1, bitRate: 32000 };
const MAX_MS = 95 * 60 * 1000;
const clock = (ms: number) => {
  const s = Math.floor(ms / 1000);
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
};

type Phase = "idle" | "recording" | "stopped" | "working";

/** Record (pause/resume, timer) -> keep the file on the device -> transcribe -> a normal text document. */
export function LectureRecorder({ visible, onClose, onDone }: { visible: boolean; onClose: () => void; onDone: () => void }) {
  const { t, locale, date } = useI18n();
  const { theme } = useTheme();
  const { user, supabase: sb } = useUser();
  const recorder = useAudioRecorder(OPTIONS);
  const state = useAudioRecorderState(recorder, 500);
  const [phase, setPhase] = useState<Phase>("idle");
  const [notice, setNotice] = useState<{ text: string; tone?: "warning" } | null>(null);
  const [stoppedMs, setStoppedMs] = useState(0);

  async function start() {
    setNotice(null);
    const perm = await requestRecordingPermissionsAsync();
    if (!perm.granted) return setNotice({ text: t("lecture.micDenied") });
    await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
    await recorder.prepareToRecordAsync();
    recorder.record();
    setPhase("recording");
  }
  async function stop() {
    setStoppedMs(state.durationMillis);
    await recorder.stop();
    await setAudioModeAsync({ allowsRecording: false }).catch(() => {});
    setPhase("stopped");
  }
  useEffect(() => {
    if (phase === "recording" && state.durationMillis >= MAX_MS) void stop();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- stop() only reads the latest state
  }, [state.durationMillis, phase]);

  async function transcribe() {
    if (!recorder.uri) return;
    setPhase("working");
    const out = await transcribeRecording(sb, user.id, { uri: recorder.uri, title: t("lecture.docTitle", { date: date(new Date().toISOString()) }), language: locale }).catch((e) => ({ kind: "failed" as const, message: e instanceof Error ? e.message : "" }));
    setPhase("stopped");
    if (out.kind === "done") {
      onDone();
      return close();
    }
    setNotice({ text: out.kind === "not_configured" ? t("lecture.notConfigured") : out.kind === "too_long" ? t("lecture.tooLong") : t("lecture.failed", { reason: out.message }), tone: "warning" });
  }
  function close() {
    if (recorder.isRecording) void recorder.stop();
    setPhase("idle");
    setNotice(null);
    onClose();
  }

  const label = phase === "recording" ? (state.isRecording ? t("lecture.recording") : t("lecture.paused")) : phase === "stopped" ? t("lecture.ready", { duration: clock(stoppedMs) }) : phase === "working" ? t("lecture.working") : t("lecture.consent");
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={close}>
      <View style={{ flex: 1, backgroundColor: theme.overlay, justifyContent: "flex-end" }}>
        <View style={{ backgroundColor: theme.bg, borderTopLeftRadius: radii.xxl, borderTopRightRadius: radii.xxl, borderCurve: "continuous", padding: spacing.lg, paddingBottom: spacing.xl, gap: spacing.md }}>
          <AppText style={{ fontWeight: "600", fontSize: 18 }}>{t("lecture.title")}</AppText>
          <AppText accessibilityLiveRegion="polite" style={{ fontSize: 44, fontWeight: "300", textAlign: "center" }}>
            {clock(phase === "stopped" || phase === "working" ? stoppedMs : state.durationMillis)}
          </AppText>
          <AppText muted style={{ textAlign: "center" }}>
            {label}
          </AppText>
          {notice ? <Notice text={notice.text} {...(notice.tone ? { tone: notice.tone } : {})} /> : null}
          {phase === "idle" ? <Button title={t("lecture.start")} onPress={() => void start()} /> : null}
          {phase === "recording" ? (
            <View style={{ gap: spacing.sm }}>
              <Button title={state.isRecording ? t("lecture.pause") : t("lecture.resume")} variant="secondary" onPress={() => (state.isRecording ? recorder.pause() : recorder.record())} />
              <Button title={t("lecture.stop")} onPress={() => void stop()} />
            </View>
          ) : null}
          {phase === "stopped" || phase === "working" ? <Button title={t("lecture.transcribe")} loading={phase === "working"} onPress={() => void transcribe()} /> : null}
          <Button title={t("lecture.cancel")} variant="secondary" disabled={phase === "working"} onPress={close} />
        </View>
      </View>
    </Modal>
  );
}
