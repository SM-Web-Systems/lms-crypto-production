import { ArrowLeft, ExternalLink } from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';
import { catalogueCourse, catalogueCourseSlug } from '../utils/courseCatalogue';

export default function CourseEnrolment() {
  const [params] = useSearchParams();
  const course = catalogueCourse(params.get('course'));

  return (
    <div className="min-h-screen bg-white">
      <header className="border-b border-neutral-200">
        <div className="mx-auto max-w-7xl px-5 py-2 sm:px-8">
          <Link to="/#topics" reloadDocument className="inline-flex min-h-11 items-center gap-2 font-semibold text-primary-dark">
            <img src="/logo.png" alt="" className="h-9 w-9 rounded-lg" />
            SM Web Systems
          </Link>
        </div>
      </header>
      <main className="mx-auto max-w-2xl px-5 py-10 sm:px-8 sm:py-16">
        <Link to="/#topics" reloadDocument className="inline-flex min-h-11 items-center gap-2 font-semibold text-accent-teal underline">
          <ArrowLeft size={18} aria-hidden /> Explore courses
        </Link>
        {course ? (
          <>
            <h1 className="mt-4 text-3xl font-bold tracking-tight text-primary-dark sm:text-4xl">{course.name}</h1>
            <p className="mt-3 text-sm font-medium text-neutral-600">{course.level} · {course.format}</p>
            <p className="mt-4 text-neutral-700">{course.description}</p>
            <section className="mt-8 rounded-2xl border border-neutral-200 bg-neutral-50 p-5 sm:p-6">
              <h2 className="text-xl font-bold text-primary-dark">How to join</h2>
              <p className="mt-2 text-neutral-700">If you have an invitation, open the link in your email and sign in with the address it was sent to. If you need an invitation, contact the course organiser.</p>
              <Link to={'/student?catalogue=' + catalogueCourseSlug(course)} className="mt-4 inline-flex min-h-11 items-center rounded-lg bg-primary-dark px-4 font-semibold text-white hover:bg-primary-medium">Sign in to your learning dashboard</Link>
              <div className="mt-3 flex flex-wrap gap-x-5">
                <Link to="/help" className="inline-flex min-h-11 items-center font-medium text-accent-teal underline">Get help with enrolment</Link>
                <a href={course.href} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center gap-1.5 font-medium text-accent-teal underline">
                  View syllabus on SM Web Systems <ExternalLink size={14} aria-hidden />
                </a>
              </div>
            </section>
          </>
        ) : (
          <>
            <h1 className="mt-4 text-3xl font-bold text-primary-dark">Course not found</h1>
            <p className="mt-3 text-neutral-700">Choose a course from the catalogue to see how to join.</p>
          </>
        )}
      </main>
    </div>
  );
}
