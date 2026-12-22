import { Router } from 'express';
import {
  getCourses,
  getCourse,
  createCourse,
  updateCourse,
  deleteCourse,
  importCourseContent,
  importZipContent,
  importGitHubContent,
  getCourseMembers,
  addCourseMember,
  removeCourseMember,
  getLecturers,
  addLecturer,
  removeLecturer,
  submitForApproval,
  approveCourse,
  rejectCourse,
  setCertificateTiers,
  listCourseTAs,
  assignTA,
  removeTA,
  approveMaterial,
  rejectMaterial,
} from '../controllers/coursesController.js';
import { getCourseSubmissions } from '../controllers/submissionsController.js';
import { archiveCourseHandler, restoreCourseHandler } from '../controllers/courseArchiveController.js';
import { authenticate } from '../middleware/auth.js';
import { requirePermission, requireCourseScope, requireCourseManagementScope } from '../middleware/rbac.js';
import { uploadZip } from '../utils/fileUpload.js';
import courseVideoReleaseRoutes from './courseVideoReleaseRoutes.js';

const router = Router();

router.use(authenticate);

/**
 * @openapi
 * /courses:
 *   get:
 *     tags: [Courses]
 *     summary: List courses
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: List of courses }
 */
router.get('/', requirePermission('course.view'), getCourses);
/**
 * @openapi
 * /courses/{id}/members:
 *   get:
 *     tags: [Courses]
 *     summary: Get course members
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: List of course members }
 */
router.get('/:id/members', requirePermission('course.view'), getCourseMembers);
/**
 * @openapi
 * /courses/{id}/members:
 *   post:
 *     tags: [Courses]
 *     summary: Enroll member in course
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [userId]
 *             properties:
 *               userId: { type: string }
 *     responses:
 *       201: { description: Member enrolled }
 *       403: { description: Requires course.enroll_others }
 */
router.post('/:id/members', requirePermission('course.enroll_others'), requireCourseManagementScope, addCourseMember);
/**
 * @openapi
 * /courses/{id}/members/{userId}:
 *   delete:
 *     tags: [Courses]
 *     summary: Remove member from course
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *       - in: path
 *         name: userId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Member removed }
 */
router.delete('/:id/members/:userId', requirePermission('course.enroll_others'), requireCourseManagementScope, removeCourseMember);
// Phase 1 Course-Centric IA: submissions scoped to a course
/**
 * @openapi
 * /courses/{courseId}/submissions:
 *   get:
 *     tags: [Courses]
 *     summary: Get submissions for a course
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: courseId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Course submissions }
 */
router.get('/:courseId/submissions', requireCourseScope, getCourseSubmissions);
// Lecturer assignment — Phase C (registered before /:id to avoid param collision)
/**
 * @openapi
 * /courses/{id}/lecturers:
 *   get:
 *     tags: [Courses]
 *     summary: List assigned lecturers
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: List of lecturers }
 *       403: { description: Requires user.manage }
 */
router.get('/:id/lecturers', requirePermission('user.manage'), requireCourseManagementScope, getLecturers);
/**
 * @openapi
 * /courses/{id}/lecturers:
 *   post:
 *     tags: [Courses]
 *     summary: Assign lecturer to course
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [userId]
 *             properties:
 *               userId: { type: string }
 *     responses:
 *       201: { description: Lecturer assigned }
 */
router.post('/:id/lecturers', requirePermission('user.manage'), requireCourseManagementScope, addLecturer);
/**
 * @openapi
 * /courses/{id}/lecturers/{lecturerUserId}:
 *   delete:
 *     tags: [Courses]
 *     summary: Remove lecturer from course
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *       - in: path
 *         name: lecturerUserId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Lecturer removed }
 */
router.delete('/:id/lecturers/:lecturerUserId', requirePermission('user.manage'), requireCourseManagementScope, removeLecturer);
/**
 * @openapi
 * /courses/{id}:
 *   get:
 *     tags: [Courses]
 *     summary: Get single course
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Course data }
 *       404: { description: Course not found }
 */
/**
 * @openapi
 * /courses/{id}/archive:
 *   post:
 *     tags: [Courses]
 *     summary: Archive a course (suspended or replaced by a newer version)
 *     description: >
 *       The course stops showing in course pickers and takes no new learners. Learners who already
 *       have it keep it; certificates, payments, rewards and public certificate pages keep the course
 *       and its name. Calling it again on an archived course updates the reason and newer course.
 *       Audited as course.archived / course.suspended / course.archive_updated.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               reason: { type: string, maxLength: 500 }
 *               replacedByCourseId: { type: string, description: The newer version of this course }
 *               mode: { type: string, enum: [archived, suspended], description: "suspended also hides the course from the learners who have it" }
 *               grantReplacement: { type: boolean, description: Give everyone who has this course the newer course too }
 *     responses:
 *       200: { description: Archive details }
 *       403: { description: Requires course.delete within the administrator's course scope }
 *       404: { description: Course not found }
 * /courses/{id}/restore:
 *   post:
 *     tags: [Courses]
 *     summary: Restore an archived course
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Course restored }
 *       409: { description: Course is not archived }
 */
router.post('/:id/archive', requirePermission('course.delete'), requireCourseManagementScope, archiveCourseHandler);
router.post('/:id/restore', requirePermission('course.delete'), requireCourseManagementScope, restoreCourseHandler);
// Phase D: Course approval workflow (must be before /:id catch-all)
router.post('/:id/submit-for-approval', requirePermission('course.manage'), requireCourseManagementScope, submitForApproval);
router.post('/:id/approve', requirePermission('course.approve'), requireCourseManagementScope, approveCourse);
router.post('/:id/reject', requirePermission('course.approve'), requireCourseManagementScope, rejectCourse);
router.use('/:id/video-release', courseVideoReleaseRoutes);
// Certificate tier from the course editor (lecturers while draft or rejected; administrators any time)
router.put('/:id/certificate-tiers', requirePermission('course.manage'), requireCourseManagementScope, setCertificateTiers);
// Phase D: TA assignment
router.get('/:id/tas', requirePermission('course.manage'), requireCourseManagementScope, listCourseTAs);
router.post('/:id/tas', requirePermission('course.manage'), requireCourseManagementScope, assignTA);
router.delete('/:id/tas/:userId', requirePermission('course.manage'), requireCourseManagementScope, removeTA);
// Phase D: Material approval
router.post('/:id/materials/:materialId/approve', requirePermission('course.manage'), requireCourseManagementScope, approveMaterial);
router.post('/:id/materials/:materialId/reject', requirePermission('course.manage'), requireCourseManagementScope, rejectMaterial);

router.get('/:id', requirePermission('course.view'), getCourse);
/**
 * @openapi
 * /courses:
 *   post:
 *     tags: [Courses]
 *     summary: Create course
 *     security: [{ bearerAuth: [] }]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [title]
 *             properties:
 *               title: { type: string }
 *               description: { type: string }
 *     responses:
 *       201: { description: Course created }
 *       403: { description: Requires course.create }
 */
router.post('/', requirePermission('course.create'), createCourse);
/**
 * @openapi
 * /courses/{id}:
 *   put:
 *     tags: [Courses]
 *     summary: Update course
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Course updated }
 *       403: { description: Requires course.manage }
 */
router.put('/:id', requirePermission('course.manage'), requireCourseManagementScope, updateCourse);
/**
 * @openapi
 * /courses/{id}/import/zip:
 *   post:
 *     tags: [Courses]
 *     summary: Upload ZIP to preview course import
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         multipart/form-data:
 *           schema:
 *             type: object
 *             required: [zipfile]
 *             properties:
 *               zipfile: { type: string, format: binary }
 *     responses:
 *       200: { description: Preview of extracted course structure }
 *       400: { description: Invalid ZIP or no extractable files }
 *       403: { description: Requires course.manage }
 *       404: { description: Course not found }
 */
// ZIP import registered before generic import (more-specific route first)
router.post('/:id/import/zip', requirePermission('course.manage'), requireCourseManagementScope, uploadZip.single('zipfile'), importZipContent);
/**
 * @openapi
 * /courses/{id}/import/github:
 *   post:
 *     tags: [Courses]
 *     summary: Import course content from a public GitHub repository
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [repoUrl]
 *             properties:
 *               repoUrl: { type: string, description: "GitHub repository URL" }
 *               subPath: { type: string, description: "Subdirectory to import from" }
 *               ref: { type: string, description: "Branch or tag (default: main)" }
 *     responses:
 *       200: { description: Preview of extracted course structure }
 *       400: { description: Invalid URL or ZIP }
 *       403: { description: Non-whitelisted org or insufficient permissions }
 *       404: { description: Course or repo not found }
 */
router.post('/:id/import/github', requirePermission('course.manage'), requireCourseManagementScope, importGitHubContent);
/**
 * @openapi
 * /courses/{id}/import:
 *   post:
 *     tags: [Courses]
 *     summary: Import sections into an existing course
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [sections]
 *             properties:
 *               mode: { type: string, enum: [append, replace], description: "append (default) or replace existing sections" }
 *               sections:
 *                 type: array
 *                 items:
 *                   type: object
 *                   required: [title]
 *                   properties:
 *                     title: { type: string }
 *                     objective: { type: string }
 *                     outcome: { type: string }
 *                     items:
 *                       type: array
 *                       items:
 *                         type: object
 *                         required: [type, title]
 *                         properties:
 *                           type: { type: string, enum: [video, link, pdf, text, audio, quiz, assignment, download] }
 *                           title: { type: string }
 *                           url: { type: string }
 *                           quizId: { type: string }
 *                           fileName: { type: string }
 *     responses:
 *       200: { description: Import result with sectionsImported, itemsImported, and updated course }
 *       400: { description: Validation errors }
 *       403: { description: Requires course.manage }
 *       404: { description: Course not found }
 */
router.post('/:id/import', requirePermission('course.manage'), requireCourseManagementScope, importCourseContent);
/**
 * @openapi
 * /courses/{id}:
 *   delete:
 *     tags: [Courses]
 *     summary: Delete course
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Course deleted }
 *       403: { description: Requires course.manage }
 */
router.delete('/:id', requirePermission('course.delete'), requireCourseManagementScope, deleteCourse);

export default router;
