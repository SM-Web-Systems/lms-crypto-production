import { useState } from 'react';
import { Linking } from 'react-native';
import { ErrorBanner } from '@/components/ErrorBanner';
import { Button } from '@/components/ui/Button';

export function SignedOutSupportLink({ url }: { url: string }) {
  const [error, setError] = useState(false);
  return <>
    <Button label="Contact support" variant="outline" onPress={() => {
      setError(false);
      void Linking.openURL(url).catch(() => setError(true));
    }} />
    {error ? <ErrorBanner message="Could not open the support contact page." /> : null}
  </>;
}
