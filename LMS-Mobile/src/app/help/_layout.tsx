import { Stack } from 'expo-router';
import { HelpVisitProvider } from '@/context/HelpVisitContext';

export default function HelpLayout() {
  return <HelpVisitProvider>
    <Stack screenOptions={{ headerShown: false }} />
  </HelpVisitProvider>;
}
