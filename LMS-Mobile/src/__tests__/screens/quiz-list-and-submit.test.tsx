import { render, screen, fireEvent } from '@testing-library/react-native';
import QuizzesScreen from '@/app/(student)/quizzes';
import { quizService } from '@/services/quizService';

jest.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1' } }) }));
jest.mock('@/services/quizService', () => ({
  quizService: { getAll: jest.fn(), getCompletionsForUser: jest.fn(), getCompletion: jest.fn(), submitQuiz: jest.fn() },
}));
jest.mock('@/components/QuizRewardNote', () => ({ QuizRewardNote: () => null }));
const svc = quizService as jest.Mocked<typeof quizService>;

const quiz = (id: string, title: string) => ({
  id, title, description: '', questions: [
    { id: `${id}-q1`, question: 'First?', type: 'short_answer', order: 1 },
    { id: `${id}-q2`, question: 'Second?', type: 'short_answer', order: 2 },
  ],
}) as never;

beforeEach(() => {
  jest.clearAllMocks();
  svc.getAll.mockResolvedValue([quiz('a', 'Quiz A'), quiz('b', 'Quiz B')]);
});

describe('quiz list results', () => {
  it('loads every result in one request and shows the newest score', async () => {
    svc.getCompletionsForUser.mockResolvedValue([
      { quizId: 'a', score: 90, passed: true } as never,
      { quizId: 'a', score: 40, passed: false } as never,
    ]);
    render(<QuizzesScreen />);
    expect(await screen.findByText('90%')).toBeTruthy();
    expect(screen.getByText('Not taken')).toBeTruthy(); // Quiz B
    expect(svc.getCompletionsForUser).toHaveBeenCalledTimes(1);
    expect(svc.getCompletion).not.toHaveBeenCalled();
  });

  it('says results are unavailable, not "Not taken", when they fail to load, and retries', async () => {
    svc.getCompletionsForUser.mockRejectedValueOnce(new Error('offline')).mockResolvedValue([]);
    render(<QuizzesScreen />);
    expect(await screen.findByText('Could not load your quiz results.')).toBeTruthy();
    expect(screen.getAllByText('Result unavailable')).toHaveLength(2);
    expect(screen.queryByText('Not taken')).toBeNull();
    fireEvent.press(screen.getByText('Try again'));
    expect(await screen.findAllByText('Not taken')).toHaveLength(2);
  });
});

describe('standalone quiz submit', () => {
  it('needs every question answered, like the lesson quiz', async () => {
    svc.getCompletionsForUser.mockResolvedValue([]);
    svc.submitQuiz.mockResolvedValue({ quizId: 'a', score: 100, passed: true, completedAt: '2026-12-29T00:00:00.000Z' } as never);
    render(<QuizzesScreen />);
    fireEvent.press(await screen.findByText('Quiz A'));
    fireEvent.press(screen.getByText('Start quiz'));
    fireEvent.changeText(screen.getByPlaceholderText('Type your answer'), 'one');
    fireEvent.press(screen.getByText('Next'));
    expect(screen.getByText(/Answer every question to submit \(1 left\)/)).toBeTruthy();
    fireEvent.press(screen.getByText('Submit'));
    expect(svc.submitQuiz).not.toHaveBeenCalled();
    fireEvent.changeText(screen.getByPlaceholderText('Type your answer'), 'two');
    expect(screen.queryByText(/Answer every question/)).toBeNull();
    fireEvent.press(screen.getByText('Submit'));
    expect(svc.submitQuiz).toHaveBeenCalledWith('a', { 'a-q1': 'one', 'a-q2': 'two' });
  });
});
