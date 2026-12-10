import { pathToFileURL } from 'node:url';
import type { Database } from 'better-sqlite3';

const day = 9 * 60;
const categories = [
  ['course-content', 'Course content', 'course', 'normal', 1, 2 * day, 5 * day,
    ['Lesson unclear', 'Assignment question', 'Quiz answer', 'Missing material']],
  ['grades-submissions', 'Grades and submissions', 'course', 'normal', 1, 2 * day, 5 * day,
    ['Grade dispute', 'Submission not received', 'Late submission', 'Feedback request']],
  ['access-login', 'Access and login', 'system', 'high', 0, 4 * 60, day,
    ["Can't sign in", 'SSO or Amma Wallet sign-in', 'Password reset', 'Course code not working']],
  ['technical-error', 'Technical error', 'system', 'high', 0, 4 * 60, 2 * day,
    ['Page error', "Video won't play", 'Upload fails', "Quiz won't submit"]],
  ['account-profile', 'Account and profile', 'system', 'normal', 0, day, 3 * day,
    ['Change email or name', 'Delete account', 'Privacy request']],
  ['billing-payments', 'Billing and payments', 'billing', 'high', 0, day, 3 * day,
    ['Failed payment', 'Refund', 'Invoice or receipt', 'Wallet top-up', 'Wrong charge']],
  ['feedback-other', 'Feedback and other', 'system', 'low', 0, 3 * day, null,
    ['Feature idea', 'Complaint', 'Something else']],
] as const;

const articles = [
  ["access-login", "cannot-sign-in", "I can't sign in",
    "email login credentials",
    "1. Open the LMS sign-in page and choose **Sign in with AmmaWallet** if that is how you joined.\n2. If you use LMS email sign-in, use the email on your account and double-check the address and password.\n3. If the message mentions verification, verify the email in AmmaWallet and then return to the LMS. For an LMS password, use **Forgot password?**."],
  ["access-login", "ammawallet-sso", "Signing in with Amma Wallet or SSO doesn't work",
    "single sign-on AmmaWallet wallet callback unverified link required",
    "1. Start with **Sign in with AmmaWallet** on the LMS sign-in page and finish the prompts in the same browser tab.\n2. Check that your AmmaWallet email is verified and matches the email you use for the course. If the LMS asks you to link an existing account, follow the on-screen instructions.\n3. If the redirect fails, try a fresh tab in the same browser and note the exact error message. Keep recovery phrases and one-time codes private."],
  ["access-login", "reset-password", "Reset or change my password",
    "forgot credentials reset link expiry",
    "1. For an LMS password, open the email sign-in form and choose **Forgot password?**.\n2. Enter the email used for LMS sign-in. Check your inbox and spam folder. Use the newest reset email within one hour.\n3. If you sign in through AmmaWallet, reset your password in AmmaWallet and return to the LMS."],
  ["access-login", "invalid-course-code", "My course code says it's invalid or already used",
    "enrol enroll registration redemption invitation code",
    "1. Copy the course code again, leaving out spaces before or after it.\n2. Look in **My courses** or check your dashboard invitations. You may already have joined using this account.\n3. If the code is still rejected, ask the person who invited you to verify the course and send a current invitation for the email you use."],
  ["access-login", "missing-course", "I signed up but can't see my course",
    "missing enrollment dashboard student",
    "1. Confirm that the signed-in email matches the invitation.\n2. Check invitations on the student dashboard. Accept the invitation, or open the course invitation link again while signed in.\n3. Open **My courses**. If the course is still missing, ask the course team to verify your enrolment."],
  ["access-login", "too-many-attempts", "I'm locked out after too many attempts",
    "rate limit throttle too many requests",
    "1. Stop retrying for the period shown in the message. If the page gives no duration, wait a few minutes before trying again.\n2. Try your usual sign-in method once. If you forgot the password, use the reset flow for that sign-in method.\n3. If the message returns, write down its exact wording and the time it appeared."],
  ["technical-error", "page-error", "A page shows an error or stays blank",
    "white screen crash error id",
    "1. Save any text you entered. Reload the page once, then try opening it from the LMS menu.\n2. Check whether the same page opens in another supported browser or a private window. Avoid clearing site data while unsaved work is open.\n3. Note the page, time and error ID if the screen shows one."],
  ["technical-error", "video-buffering", "Videos won't play or keep buffering",
    "stream video youtube playback subtitles",
    "1. Check your connection and pause other downloads. Reduce playback quality if the player offers that option.\n2. Reload the lesson and try again. For an embedded player, check whether your browser is blocking the player.\n3. If only this video fails, record the course, lesson and video title so the course team can check the source."],
  ["technical-error", "file-upload", "My file won't upload (types: PDF, DOC, DOCX, ZIP, TXT; size limit)",
    "assignment attachment upload 10 MB rejected file format",
    "1. Check the assignment's instructions for allowed types and file size. PDF, DOC, DOCX, ZIP and TXT are accepted by the general submission uploader, but an assignment can narrow the list.\n2. The default upload limit is 10 MB. Follow any stricter assignment limit or the limit shown in the upload message. Export or compress a copy if needed.\n3. Wait for the upload to finish and confirm it appears in **Submissions** before closing the page."],
  ["technical-error", "quiz-submit-error", "My quiz won't submit or lost my answers",
    "assessment network timer attempt autosave",
    "1. Keep the quiz tab open. Reconnect if you went offline, then wait for the page to respond before clicking **Submit** again.\n2. If you can leave safely, check the quiz results or attempt status before starting another attempt.\n3. Note the quiz name, time and exact error. Ask the lecturer or TA to check whether the attempt was received and what options are available."],
  ["technical-error", "missing-notifications", "Notifications or emails aren't arriving",
    "outbox push alerts inbox spam",
    "1. Check the LMS bell for in-app notifications. Look in your spam, junk and filtered folders for email.\n2. Confirm the email shown on your LMS profile. If you use AmmaWallet sign-in, verify the email in AmmaWallet.\n3. For push alerts, allow notifications in your browser or device settings and check that the app can show them."],
  ["technical-error", "browsers-mobile-app", "Supported browsers, and the mobile app",
    "Chrome Edge Firefox Safari iOS Android Expo",
    "1. Use a current version of Chrome, Edge, Firefox or Safari with JavaScript and cookies enabled.\n2. If you use the LMS mobile app, update it through the distribution link your institution provides and sign in with the same account.\n3. If a feature is unavailable on mobile or fails to load, try the same course in an updated browser."],
  ["technical-error", "support-screenshot", "How to take a screenshot for support",
    "screen capture redact Windows Mac iPhone Android",
    "1. On Windows use **Windows + Shift + S**. On a Mac use **Shift + Command + 4**. On a phone, use its screenshot shortcut.\n2. Capture the error and enough of the page to identify it. Crop or cover other learners' details, email addresses, balances and personal identifiers.\n3. Keep passwords, payment card numbers, authentication codes and wallet recovery details out of the image."],
  ["course-content", "course-materials", "Where do I find my course materials and documents?",
    "lesson weeks resources course document",
    "1. Open **My courses** and select the course.\n2. Open the relevant week, then select the lesson or document. Use the week list or the **Previous** and **Next** controls to move between items.\n3. Ask the lecturer or TA if the material is named in the schedule but absent from the course."],
  ["grades-submissions", "submit-assignment", "How do I submit an assignment?",
    "homework upload deadline submission",
    "1. In **My courses**, open the assignment and read the file and deadline requirements.\n2. Attach the requested file and submit it. Wait for the confirmation.\n3. Open **Submissions** and check that the assignment appears with the correct status."],
  ["grades-submissions", "wrong-submission-status", "My submission shows the wrong status",
    "late pending missing grading receipt",
    "1. Check **Submissions** for the course and assignment, and compare the displayed status with any submission or grading message.\n2. Keep the file and the submission time. If you already submitted successfully, check with the lecturer or TA before sending a duplicate.\n3. Include the course, assignment and what the status should be when you contact the course team."],
  ["course-content", "quiz-grading-retakes", "How are quizzes graded and can I retake one?",
    "marks quiz result score attempts grading",
    "1. Open the quiz from **My courses** and review your result or attempt history when available.\n2. Check the quiz instructions for grading rules and how many attempts are allowed. Only use **Retake** if the quiz offers another attempt.\n3. Ask the lecturer or TA to review a marking question. Include the quiz and question number."],
  ["course-content", "ask-lecturer-ta", "How to ask my lecturer or TA a question",
    "instructor teaching assistant messages forum",
    "1. Include the course and the lesson, assignment or quiz title when you message the lecturer or TA in **Messages**.\n2. State what you tried and which part is unclear.\n3. Use the course discussion for general questions where available. Keep grades and personal documents in private messages."],
  ["grades-submissions", "grade-review", "How to request a grade review",
    "marks dispute appeal feedback regrade",
    "1. Open **Submissions** or the quiz result and read the feedback and rubric.\n2. Contact the lecturer or TA with the course, item, and the specific mark or feedback you want reviewed. Include the rubric point if available.\n3. Keep the original submission and wait for confirmation before resubmitting."],
  ["grades-submissions", "late-submission", "Deadlines and late submissions",
    "due date extension timezone late assignment",
    "1. Open the assignment and confirm its deadline and time zone.\n2. If the LMS still accepts the file, submit it and check the status. Late penalties or extensions follow course rules.\n3. If submission is closed, contact the lecturer or TA with the assignment and any prior extension approval."],
  ["account-profile", "edit-profile", "Change my name, email or profile",
    "profile settings edit account identity",
    "1. Open your account menu and choose **Profile** to edit the fields the LMS makes available.\n2. For fields managed by AmmaWallet, update them there and sign in again with AmmaWallet.\n3. If an LMS name or email field is locked, ask your institution's LMS administrator about the account change."],
  ["account-profile", "delete-account-data", "Delete my account or download my data",
    "privacy data export account deletion personal information",
    "1. Open **Profile** and look for available account or privacy controls.\n2. If you plan to delete an account, request or download the data you need first and save receipts or certificates separately.\n3. If your institution manages your account or the option is unavailable, ask its LMS administrator how to submit a privacy request."],
  ["account-profile", "certificate-missing", "My certificate or NFT credential hasn't arrived",
    "badge Stellar NFT verify certificate issuance",
    "1. Check the course completion requirements, including assessments or progress that may still be pending.\n2. Check **Certificates & Badges** in your student workspace for an issued credential.\n3. If the course uses an NFT credential, confirm that your wallet is linked and check any status shown there. Ask the course team to check eligibility if the credential still does not appear."],
  ["billing-payments", "failed-payment", "Payment failed or was declined",
    "Paystack card Stellar wallet checkout reference funds",
    "1. Check **Payments** for the status and payment method before retrying.\n2. For Paystack, confirm your card details and any bank approval step. For a wallet transfer, confirm the asset, network and available balance shown in checkout.\n3. If funds were debited, keep the reference and wait for the status to update before trying to pay again."],
  ["billing-payments", "duplicate-charge", "I was charged twice or the wrong amount",
    "duplicate overcharge payment dispute",
    "1. Compare your bank or wallet record with the transactions shown in **Payments**.\n2. Keep the relevant references, amounts, currency and dates. A pending card authorisation can look like a separate charge.\n3. Report the charge through your institution's established billing channel. Do not share card numbers or wallet recovery phrases."],
  ["billing-payments", "refund", "Refund policy and how to request a refund",
    "refund eligibility policy payment dispute",
    "1. Check the refund terms shown by the course provider or institution when you enrolled.\n2. Open **Payments** and find the transaction reference. Request the refund through your institution's established billing channel and give the reason and reference.\n3. Keep the outcome or confirmation. Refund eligibility and processing time depend on the provider's policy and payment method."],
  ["billing-payments", "invoice-receipt", "Get an invoice or receipt",
    "tax invoice payment proof download pdf",
    "1. Open **Payments** in your student workspace and find the completed transaction.\n2. Use the receipt download action beside that payment, where available. If the course was paid by a sponsor, ask the sponsor to check its billing records.\n3. For an invoice or a missing receipt, keep the transaction reference and follow the institution's billing process."],
  ["billing-payments", "stellar-payment-pending", "I paid in XLM or USDC but it hasn't confirmed",
    "Stellar transaction hash memo destination confirmation AmmaWallet",
    "1. Compare the transfer with the payment instructions. Check the asset, Stellar network, receiving address and the memo if the LMS supplied one.\n2. Save the transaction hash and open **Payments** to check the status again. A confirmed on-chain transfer may take time to be matched.\n3. Avoid sending a second payment while the first is unresolved. If it still has not confirmed, report it through your institution's established billing channel with the transaction hash."],
  ["billing-payments", "paystack-pending", "My Paystack card payment is stuck on pending",
    "card callback checkout payment reference",
    "1. Return to **Payments** and refresh the status after completing Paystack checkout and any bank authentication.\n2. Compare the Paystack reference against the LMS payment and check whether the bank shows a debit or a pending authorisation.\n3. If you were debited and the LMS still shows pending, keep both references and report the pending payment through your institution's established billing channel."],
  ["feedback-other", "support-response-times", "How support works and response times",
    "contact helpdesk SLA hours course team feedback",
    "1. Search the Help Centre by issue or category. Course and grades issues belong with course staff. Access, technical and account issues are handled by LMS administrators. Billing uses the restricted billing workflow.\n2. The planned first-response targets are four business hours for access or technical issues, one business day for account or billing, two for course or grades, and three for feedback.\n3. The support plan uses weekdays from 08:00 to 17:00 Africa/Johannesburg. Response targets are separate from resolution times."],
] as const;

export function seedHelpCenter(db: Database) {
  const insertCategory = db.prepare(`
    INSERT INTO support_categories (id, slug, name, queue, default_priority, requires_course,
      sla_first_response_min, sla_resolve_min, subcategories) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT DO NOTHING
  `);
  const insertArticle = db.prepare(`
    INSERT INTO kb_articles (id, slug, title, body_md, category_id, keywords, published)
    SELECT ?, ?, ?, ?, id, ?, 1 FROM support_categories WHERE slug = ? AND deleted_at IS NULL
    ON CONFLICT DO NOTHING
  `);
  return db.transaction(() => {
    let newCategories = 0;
    let newArticles = 0;
    for (const [slug, name, queue, priority, requiresCourse, first, resolve, subcategories] of categories) {
      newCategories += insertCategory.run(
        `help-category-${slug}`, slug, name, queue, priority, requiresCourse, first, resolve, JSON.stringify(subcategories),
      ).changes;
    }
    for (const [category, slug, title, keywords, body] of articles) {
      // Prefer the stable seed ID when an editor has renamed the category.
      const target = db.prepare('SELECT slug FROM support_categories WHERE id = ?').get(`help-category-${category}`) as { slug: string } | undefined;
      newArticles += insertArticle.run(`help-article-${slug}`, slug, title, body, keywords, target?.slug ?? category).changes;
    }
    return { newCategories, newArticles };
  }).immediate();
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const { db, close } = await import('../config/database.js');
  try {
    const { newCategories, newArticles } = seedHelpCenter(db);
    console.info(`Help Centre seed added ${newCategories} categories and ${newArticles} articles`);
  } finally {
    close();
  }
}
