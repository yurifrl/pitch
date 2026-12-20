/**
 * The pieces every screen is built from, sized as the mocks size them: the
 * round icon button, the panel card, the eyebrow label, the two buttons, the
 * small pill button, the tag, the thin progress bar and the confirm sheet.
 */

import type { ReactNode } from "react";
import {
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { color, font, space } from "./theme";

/**
 * A screen: the dark ground, scrolling, kept clear of the notch and the home bar.
 * The browser preview has no notch, so it keeps the room the phone's status bar
 * takes, and the screenshots line up with the mocks.
 *
 * On iOS the keyboard does not resize the window, so the screen makes room for
 * it itself: the scroll area and the footer button rise above it, and the
 * focused field stays in view. Dragging the content down, or tapping outside
 * a field, puts the keyboard away. Android resizes the window on its own.
 */
export function Screen({ children, footer }: { children: ReactNode; footer?: ReactNode }) {
  const insets = useSafeAreaInsets();
  const top = Platform.OS === "web" ? 50 : insets.top;
  const bottom = Math.max(insets.bottom, Platform.OS === "web" ? 22 : 12);
  return (
    <KeyboardAvoidingView style={[styles.screen, { paddingTop: top }]} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      <ScrollView
        contentContainerStyle={{ paddingBottom: footer === undefined ? bottom + 16 : 16 }}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode={Platform.OS === "ios" ? "interactive" : "on-drag"}
      >
        <Pressable onPress={Keyboard.dismiss} accessible={false} style={styles.dismissArea}>
          {children}
        </Pressable>
      </ScrollView>
      {footer === undefined ? null : <View style={[styles.footer, { paddingBottom: bottom }]}>{footer}</View>}
    </KeyboardAvoidingView>
  );
}

/** The mocks' header: a round button on the left, the title centred. */
export function Header({ title, icon, onPress, label }: { title: string; icon: ReactNode; onPress: () => void; label: string }) {
  return (
    <View style={styles.header}>
      <IconButton onPress={onPress} label={label}>
        {icon}
      </IconButton>
      <Text style={styles.headerTitle} accessibilityRole="header">
        {title}
      </Text>
      <View style={{ width: 36 }} />
    </View>
  );
}

export function IconButton({ children, onPress, label, size = 36 }: { children: ReactNode; onPress: () => void; label: string; size?: number }) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={8}
      style={({ pressed }) => [styles.iconButton, { width: size, height: size, borderRadius: size / 2 }, pressed && styles.pressed]}
    >
      {children}
    </Pressable>
  );
}

export function Card({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={[styles.card, style]}>{children}</View>;
}

export function Eyebrow({ children, style }: { children: ReactNode; style?: StyleProp<TextStyle> }) {
  return <Text style={[styles.eyebrow, style]}>{children}</Text>;
}

export function Button({
  title,
  onPress,
  kind = "secondary",
  disabled = false,
  style,
}: {
  title: string;
  onPress: () => void;
  kind?: "primary" | "secondary" | "danger";
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      style={({ pressed }) => [
        styles.button,
        kind === "primary" && styles.buttonPrimary,
        kind === "danger" && styles.buttonDanger,
        disabled && styles.disabled,
        pressed && styles.pressed,
        style,
      ]}
    >
      <Text style={[styles.buttonText, kind === "primary" && { color: color.onCur }, kind === "danger" && { color: color.off }]}>{title}</Text>
    </Pressable>
  );
}

/** The pill button inside a row: "Trocar", "Testar". */
export function SmallButton({ title, onPress, icon, disabled = false }: { title: string; onPress: () => void; icon?: ReactNode; disabled?: boolean }) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      style={({ pressed }) => [styles.small, disabled && styles.disabled, pressed && styles.pressed]}
    >
      {icon}
      <Text style={styles.smallText}>{title}</Text>
    </Pressable>
  );
}

export function Tag({ children, tone }: { children: string; tone: "ok" | "near" | "voice" | "off" }) {
  const tones = {
    ok: [color.ok, color.okSoft],
    near: [color.near, color.nearSoft],
    voice: [color.voice, color.voiceSoft],
    off: [color.off, color.offSoft],
  } as const;
  const [fg, bg] = tones[tone];
  return (
    <View style={[styles.tag, { backgroundColor: bg }]}>
      <Text style={[styles.tagText, { color: fg }]}>{children.toUpperCase()}</Text>
    </View>
  );
}

export function ProgressBar({ value, width, glow = false }: { value: number; width?: number; glow?: boolean }) {
  const share = `${Math.round(Math.max(0, Math.min(1, value)) * 100)}%` as const;
  return (
    <View style={[styles.bar, width !== undefined && { width }]}>
      <View style={[styles.barFill, { width: share }, glow && styles.glow]} />
    </View>
  );
}

/** A sheet from the bottom that asks before something is lost. Works on the web too, where `Alert` does not. */
export function ConfirmSheet({
  visible,
  title,
  detail,
  confirm,
  onConfirm,
  onCancel,
}: {
  visible: boolean;
  title: string;
  detail: string;
  confirm: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onCancel}>
      <Pressable style={styles.scrim} onPress={onCancel} accessibilityLabel="Fechar">
        <Pressable style={[styles.sheet, { paddingBottom: Math.max(insets.bottom, 20) }]} onPress={() => {}}>
          <Text style={styles.sheetTitle}>{title}</Text>
          <Text style={styles.sheetDetail}>{detail}</Text>
          <Button title={confirm} kind="danger" onPress={onConfirm} />
          <Button title="Cancelar" onPress={onCancel} style={{ marginTop: 10 }} />
        </Pressable>
      </Pressable>
    </Modal>
  );
}

export const text = StyleSheet.create({
  title: { fontFamily: font.ui, fontWeight: "600", fontSize: 15, lineHeight: 19, color: color.ink },
  sub: { fontFamily: font.ui, fontWeight: "500", fontSize: 12, lineHeight: 16, color: color.ink2 },
  body: { fontFamily: font.ui, fontWeight: "500", fontSize: 12.5, lineHeight: 18, color: color.ink2 },
  mono: { fontFamily: font.mono, fontSize: 13, color: color.ink2 },
});

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: color.bg },
  dismissArea: { cursor: "auto" },
  footer: { paddingHorizontal: space.edge, paddingTop: 10, backgroundColor: color.bg },
  header: { flexDirection: "row", alignItems: "center", marginHorizontal: space.edge, marginTop: 8, marginBottom: 14, gap: 12 },
  headerTitle: { flex: 1, textAlign: "center", fontFamily: font.ui, fontWeight: "600", fontSize: 17, color: color.ink },
  iconButton: { backgroundColor: color.panel2, borderWidth: 1, borderColor: color.hair2, alignItems: "center", justifyContent: "center" },
  card: { backgroundColor: color.panel, borderWidth: 1, borderColor: color.hair, borderRadius: space.radius },
  eyebrow: { fontFamily: font.ui, fontWeight: "600", fontSize: 10.5, letterSpacing: 1.5, color: color.ink3, textTransform: "uppercase" },
  button: {
    height: 52,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: color.hair2,
    backgroundColor: color.panel2,
    alignItems: "center",
    justifyContent: "center",
    flexDirection: "row",
    gap: 8,
  },
  buttonPrimary: { backgroundColor: color.cur, borderWidth: 0 },
  buttonDanger: { backgroundColor: color.offSoft, borderColor: "rgba(255,93,93,0.3)" },
  buttonText: { fontFamily: font.ui, fontWeight: "600", fontSize: 16, color: color.ink },
  small: {
    height: 34,
    paddingHorizontal: 12,
    borderRadius: 17,
    backgroundColor: color.panel3,
    borderWidth: 1,
    borderColor: color.hair2,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  smallText: { fontFamily: font.ui, fontWeight: "600", fontSize: 13, color: color.ink },
  tag: { paddingHorizontal: 7, paddingVertical: 5, borderRadius: 6 },
  tagText: { fontFamily: font.ui, fontWeight: "600", fontSize: 10, letterSpacing: 1, lineHeight: 11 },
  bar: { height: 3, borderRadius: 2, backgroundColor: "rgba(255,255,255,0.1)", overflow: "hidden", marginTop: 7 },
  barFill: { height: "100%", backgroundColor: color.voice, borderRadius: 2 },
  glow: { shadowColor: color.voice, shadowOpacity: 0.6, shadowRadius: 8, shadowOffset: { width: 0, height: 0 } },
  pressed: { opacity: 0.7 },
  disabled: { opacity: 0.4 },
  scrim: { flex: 1, backgroundColor: "rgba(0,0,0,0.55)", justifyContent: "flex-end" },
  sheet: {
    backgroundColor: color.panel,
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    borderWidth: 1,
    borderColor: color.hair2,
    paddingHorizontal: space.edge,
    paddingTop: 20,
  },
  sheetTitle: { fontFamily: font.ui, fontWeight: "700", fontSize: 18, color: color.ink, marginBottom: 6 },
  sheetDetail: { fontFamily: font.ui, fontWeight: "500", fontSize: 13.5, lineHeight: 19, color: color.ink2, marginBottom: 18 },
});
