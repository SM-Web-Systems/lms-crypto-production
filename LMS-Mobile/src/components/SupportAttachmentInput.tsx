import { useState } from 'react';
import { Text, View } from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import { ErrorBanner } from '@/components/ErrorBanner';
import { Button } from '@/components/ui/Button';
import type { SupportAttachment } from '@/services/supportService';
import { getErrorMessage } from '@/utils/apiError';

const types = ['image/jpeg', 'image/png', 'application/pdf'];
const maxSize = 5 * 1024 * 1024;

export function SupportAttachmentInput({ attachment, onChange, disabled }: {
  attachment?: SupportAttachment;
  onChange: (attachment?: SupportAttachment) => void;
  disabled?: boolean;
}) {
  const [error, setError] = useState<string>();
  const [picking, setPicking] = useState(false);

  async function pick() {
    setPicking(true);
    setError(undefined);
    try {
      const result = await DocumentPicker.getDocumentAsync({ copyToCacheDirectory: true, multiple: false, type: types });
      if (result.canceled) return;
      const asset = result.assets[0];
      if (!asset.mimeType || !types.includes(asset.mimeType)) throw new Error('Choose a PNG, JPEG or PDF file.');
      if (asset.size != null && asset.size > maxSize) throw new Error('Choose a file no larger than 5 MB.');
      onChange({ uri: asset.uri, name: asset.name, type: asset.mimeType, file: asset.file });
    } catch (error) {
      setError(getErrorMessage(error, 'Could not select an attachment.'));
    } finally {
      setPicking(false);
    }
  }

  return <View className="gap-2">
    <Text className="text-sm text-neutral-700">Optional attachment · PNG, JPEG or PDF, up to 5 MB</Text>
    {attachment ? <Text className="text-sm text-neutral-900">{attachment.name}</Text> : null}
    <Button label={attachment ? 'Change attachment' : 'Choose attachment'} variant="outline"
      onPress={() => { void pick(); }} disabled={disabled || picking} />
    {attachment ? <Button label="Remove attachment" variant="ghost" disabled={disabled || picking}
      onPress={() => { setError(undefined); onChange(); }} /> : null}
    {error ? <ErrorBanner message={error} /> : null}
  </View>;
}
