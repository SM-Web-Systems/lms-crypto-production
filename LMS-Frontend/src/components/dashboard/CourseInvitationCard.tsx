import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import api from '../../services/api';
import type { ApiResponse } from '../../types/api';
import { ApiRequestError, assertApiSuccess } from '../../utils/apiError';
import { Button } from '../Button';
import { Card, CardContent } from '../Card';

type CourseInvite = { email: string; courseName: string };
type AcceptedInvite = { courseId: string };
type Preview = { courseName: string } | { wrongAccount: true };

const unavailable = 'This invitation may have expired, been revoked, or already been used. Ask your course organiser for a new link.';
const wrongAccount = 'Sign in with the email address your invitation was sent to, then open the invitation link again.';

function invitationError(error: unknown, fallback: string) {
  if (!(error instanceof ApiRequestError)) return fallback;
  if (error.status === 404) return unavailable;
  if (error.status === 403) return wrongAccount;
  if (error.code === 'COURSE_ARCHIVED') return 'This course is archived and can’t accept new learners.';
  return fallback;
}

export function CourseInvitationCard({ token, email }: { token: string; email?: string }) {
  const navigate = useNavigate();
  const previewRequest = useRef<AbortController | null>(null);
  const [preview, setPreview] = useState<Preview>();
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState('');
  const [joining, setJoining] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    previewRequest.current = controller;
    setPreview(undefined);
    setLoading(true);
    setError('');
    setJoining(false);
    api.get<ApiResponse<CourseInvite>>('/accept', { params: { token }, signal: controller.signal })
      .then(response => {
        if (controller.signal.aborted) return;
        const invite = assertApiSuccess(response, unavailable);
        setPreview(email && invite.email.toLowerCase() === email.toLowerCase()
          ? { courseName: invite.courseName }
          : { wrongAccount: true });
      })
      .catch(err => {
        if (!controller.signal.aborted) {
          setError(invitationError(err, 'We couldn’t check this invitation. Try again or contact your course organiser.'));
        }
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [token, email, attempt]);

  const join = async () => {
    const request = previewRequest.current;
    setJoining(true);
    setError('');
    try {
      const response = await api.post<ApiResponse<AcceptedInvite>>('/accept', { token });
      const { courseId } = assertApiSuccess(response, 'We couldn’t join that course.');
      if (!courseId) throw new Error('No course was returned.');
      if (!request?.signal.aborted) {
        navigate('/student/course?' + new URLSearchParams({ course: courseId }), { replace: true });
      }
    } catch (err) {
      if (request?.signal.aborted) return;
      setError(invitationError(err, 'We couldn’t join that course. Try again or ask your course organiser for help.'));
      if (err instanceof ApiRequestError && (err.status === 403 || err.status === 404)) setPreview(undefined);
      setJoining(false);
    }
  };

  return (
    <Card>
      <CardContent className="space-y-3 p-5">
        <h2 className="text-xl font-bold text-primary-dark">Course invitation</h2>
        {loading && <p role="status">Checking your invitation…</p>}
        {error && <p role="alert" className="text-red-800">{error}</p>}
        {preview && ('courseName' in preview ? (
          <>
            <p>You’ve been invited to <strong>{preview.courseName}</strong>.</p>
            <Button type="button" onClick={join} disabled={joining}>{joining ? 'Joining…' : 'Join course'}</Button>
          </>
        ) : <p role="alert">{wrongAccount}</p>)}
        {!loading && !preview && <Button type="button" variant="outline" onClick={() => setAttempt(value => value + 1)}>Check again</Button>}
        <Link to="/student" replace className="ml-0 inline-flex min-h-11 items-center font-medium text-accent-teal underline sm:ml-3">Dismiss invitation</Link>
      </CardContent>
    </Card>
  );
}
