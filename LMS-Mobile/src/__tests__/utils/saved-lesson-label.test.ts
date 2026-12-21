jest.mock('@/services/offlineLearningNative', () => ({ supportsOfflineLearning: false, offlineLearning: {} }));
import { savedLessonLabel } from '@/components/OfflineLearningPanel';

it('labels saved media once, even when the title already says Video or Audio', () => {
  expect(savedLessonLabel({ type: 'video', title: 'Intro' })).toBe('Video: Intro');
  expect(savedLessonLabel({ type: 'video', title: 'Video: Introduction to Blockchain' })).toBe('Video: Introduction to Blockchain');
  expect(savedLessonLabel({ type: 'audio', title: 'Audio Overview: Module 1' })).toBe('Audio Overview: Module 1');
  expect(savedLessonLabel({ type: 'audio', title: 'Videography basics' })).toBe('Audio: Videography basics');
  expect(savedLessonLabel({ type: 'text', title: 'Lesson: Intro' })).toBe('Lesson: Intro');
});
