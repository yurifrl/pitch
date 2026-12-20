import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";

import { ServicesProvider, createServices } from "../services";
import { color } from "../ui/theme";

/** Built once per app run: the song runs must outlive every screen. */
const services = createServices();

export default function RootLayout() {
  return (
    <ServicesProvider services={services}>
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: color.bg }, animation: "slide_from_right" }}>
        <Stack.Screen name="index" />
        <Stack.Screen name="add" options={{ presentation: "modal", animation: "slide_from_bottom" }} />
        <Stack.Screen name="settings" />
        <Stack.Screen name="meter" />
        <Stack.Screen name="delay" />
        <Stack.Screen name="sing/[id]" />
        <Stack.Screen name="results/[id]" />
      </Stack>
      <StatusBar style="light" />
    </ServicesProvider>
  );
}
