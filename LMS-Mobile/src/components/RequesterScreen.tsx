import type { ReactNode } from 'react';
import { useRouter, type Href } from 'expo-router';
import { ScrollView, Text } from 'react-native';
import { KeyboardAvoid } from '@/components/KeyboardAvoid';
import { LoadingView } from '@/components/LoadingView';
import { Button } from '@/components/ui/Button';
import { Screen } from '@/components/ui/Screen';
import { useAuth } from '@/context/AuthContext';
import { backOr } from '@/utils/navigation';
import { canUseRequesterSupport, type RequesterPermission } from '@/utils/authorization';

export function RequesterScreen({ permission, title, fallback = '/help', children }: {
  permission: RequesterPermission;
  title: string;
  fallback?: Href;
  children: ReactNode;
}) {
  const { user, isLoading } = useAuth();
  const router = useRouter();
  return <Screen edges={['top', 'bottom', 'left', 'right']}>
    <KeyboardAvoid>
      <ScrollView key={user?.id} automaticallyAdjustKeyboardInsets keyboardShouldPersistTaps="handled"
        contentContainerClassName="w-full max-w-2xl self-center gap-4 p-4 pb-8">
        <Button label="Back" variant="ghost" fullWidth={false} className="self-start"
          onPress={() => backOr(router, fallback)} />
        <Text accessibilityRole="header" className="text-2xl font-bold text-neutral-900">{title}</Text>
        {isLoading ? <LoadingView /> : canUseRequesterSupport(user, permission) ? children : (
          <Text className="text-base text-neutral-700">
            {user ? 'Your current account cannot use this support feature.' : 'Sign in as a learner to use this support feature.'}
          </Text>
        )}
      </ScrollView>
    </KeyboardAvoid>
  </Screen>;
}
