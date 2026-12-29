/**
 * Help Centre seed content: 7 categories and the starter articles.
 *
 * Revision 2 (29 Dec 2026) rewrites the 21 Dec starter articles to match the live LMS (menu names, sign-in page,
 * upload types, local sign-out, offline learning in the app, ticket self-service) and adds new articles.
 * Articles marked `published: false` describe features whose production switches are off. They are seeded as
 * unpublished drafts; publish them in **Help articles** once the matching switch is on.
 *
 * `seedRevisions` holds the SHA-256 of `${title}\n\n${body}` for each earlier seeded version, so a refresh only
 * rewrites articles that nobody has edited in the Help articles editor.
 */

const day = 9 * 60;

export const categories = [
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

export interface SeedArticle {
  category: string;
  slug: string;
  title: string;
  keywords: string;
  body: string;
  /** Defaults to true. False seeds an unpublished draft. */
  published?: boolean;
  /** Plain note for editors: why the article is a draft or what it waits on. Not shown to readers. */
  note?: string;
}

export const articles: SeedArticle[] = [
  // ── Access and login ──────────────────────────────────────────────────────
  {
    category: 'access-login', slug: 'cannot-sign-in', title: "I can't sign in",
    keywords: 'email login credentials AmmaWallet administrator switched off disabled',
    body: "1. On the LMS sign-in page, choose **Sign in with AmmaWallet**. Most accounts use AmmaWallet. If you don't have one yet, choose **Create one on AmmaWallet**.\n2. Staff accounts with an LMS password open **Administrator sign in** and enter their email and password. If the page says the account uses AmmaWallet, use **Sign in with AmmaWallet** instead.\n3. If the message says your account has been switched off by an administrator, contact your administrator. A temporary switch-off shows the date and time (UTC) when access returns.\n4. If the message mentions verification, verify your email in AmmaWallet and come back to the LMS. Use the **Help** link on the sign-in page to report a problem that continues.",
  },
  {
    category: 'access-login', slug: 'ammawallet-sso', title: "Signing in with Amma Wallet or SSO doesn't work",
    keywords: 'single sign-on AmmaWallet wallet callback unverified link required email verification',
    body: "1. Start with **Sign in with AmmaWallet** on the LMS sign-in page and finish the AmmaWallet prompts in the same browser tab.\n2. If the LMS says your email is missing or not verified, choose **Open AmmaWallet settings**, verify the email, then sign in again. The email must match the one your course invitation was sent to.\n3. If the LMS asks you to link an existing account, follow the on-screen steps.\n4. If the return to the LMS fails, try once more in a fresh tab of the same browser and note the exact message. Never share your recovery phrase or one-time codes, including with support.",
  },
  {
    category: 'access-login', slug: 'reset-password', title: 'Reset or change my password',
    keywords: 'forgot credentials reset link expiry administrator password',
    body: "1. Most people sign in with AmmaWallet. To change that password, reset it in AmmaWallet, then return to the LMS.\n2. Staff accounts with an LMS password: on the sign-in page open **Administrator sign in** and choose **Forgot password?**. Enter the email on your LMS account.\n3. Check your inbox and spam folder. The reset link works for one hour, and only the newest link works. If it has expired, request a new one.",
  },
  {
    category: 'access-login', slug: 'invalid-course-code', title: "My course invitation link doesn't work",
    keywords: 'enrol enroll registration redemption invitation code link expired archived course code',
    body: "1. Sign in with the email address your invitation was sent to, then open the invitation link again. The **Course invitation** card on your **Dashboard** has a **Join course** button.\n2. Check **My courses** first. If the course is already there, you have joined and the link is no longer needed.\n3. If the LMS says the invitation may have expired, been revoked or already been used, ask your course organiser for a new link. Invitation links for new accounts last seven days.\n4. If the LMS says the course is archived, it no longer accepts new learners. Ask your course organiser which course to join instead.",
  },
  {
    category: 'access-login', slug: 'missing-course', title: "I signed up but can't see my course",
    keywords: 'missing enrollment dashboard student invitation my courses',
    body: "1. Check that you are signed in with the email address your invitation was sent to. A different email is a different account.\n2. Look at your **Dashboard** for invitation cards and accept the one for your course.\n3. Open **My courses**. If the course is still missing, ask your course organiser or LMS administrator to check your enrolment. Tell them the email you sign in with.",
  },
  {
    category: 'access-login', slug: 'too-many-attempts', title: "I'm locked out after too many attempts",
    keywords: 'rate limit throttle too many requests login attempts',
    body: "1. If the LMS says there were too many login attempts, stop retrying and wait 15 minutes. Each new attempt can restart the wait.\n2. Then try once with your usual sign-in method. If you forgot the password, use the reset steps for that method first.\n3. If the message comes back after the wait, note its exact wording and the time and report it through the **Help** link on the sign-in page.",
  },
  {
    category: 'access-login', slug: 'signing-out', title: 'Signing out, and signing out other devices',
    keywords: 'sign out log out logout device session AmmaWallet stays signed in revoke',
    body: "1. On the website, open the menu under your name at the top right and choose **Sign out**. In the app, use **Sign out** on your **Profile** or on **Account and security**.\n2. Signing out of the LMS only signs out this device. Your AmmaWallet stays signed in, so sign out of AmmaWallet separately if you share the device.\n3. In the app, signing out also erases the lessons saved on that phone for offline use. Sync your progress first.\n4. To sign out another device, open **Profile** > **Account and security** in the app and choose **Revoke session** beside it.",
  },
  {
    category: 'access-login', slug: 'sponsored-cohort-joining', title: 'How learners join a sponsored cohort',
    keywords: 'sponsor cohort add learners request administrator approve invitation sponsored',
    body: "1. **Sponsors:** in your sponsor portal, open the cohort and use **Ask an administrator to add learners**. Enter each learner's email and choose **Send request**. You can cancel a request while it is pending.\n2. **Administrators** review the requests on the **Cohorts** tab of **Sponsor Portal** and approve or reject each one. The sponsor is told the outcome. Only administrators can add learners to a cohort.\n3. **Learners** who already have an account are added to the course and get an enrolment email. Learners without an account get an invitation email. They create an AmmaWallet account with that same email and open the link within seven days.\n4. Archived courses can't take new learners.",
    published: true,
    note: 'Describes PR #400 (admins-only cohort invites). Publish only after the deploy that contains #400.',
  },

  // ── Technical error ──────────────────────────────────────────────────────
  {
    category: 'technical-error', slug: 'page-error', title: 'A page shows an error or stays blank',
    keywords: 'white screen crash error id',
    body: "1. Save any text you entered. Reload the page once, then try opening it from the LMS menu.\n2. Check whether the same page opens in another supported browser or a private window. Avoid clearing site data while unsaved work is open.\n3. Note the page, time and error ID if the screen shows one.",
  },
  {
    category: 'technical-error', slug: 'video-buffering', title: "Videos won't play or keep buffering",
    keywords: 'stream video youtube playback subtitles buffering watch on youtube',
    body: "1. Check your connection and pause other downloads. Lower the playback quality in the player if it offers that.\n2. Most lesson videos play from YouTube. If the embedded player won't start, check that your browser isn't blocking it, or use **Watch on YouTube** below the video. On a phone, **Save in YouTube app** keeps it for later.\n3. In the LMS app, a video saved for offline use plays from the copy on your phone. If the app says the video wasn't saved, connect and save the course again in **Offline mode**.\n4. If only one video fails, note the course, lesson and video title so the course team can check it.",
  },
  {
    category: 'technical-error', slug: 'file-upload', title: "My file won't upload (allowed types and size limit)",
    keywords: 'assignment attachment upload 10 MB rejected file format pdf docx zip image',
    body: "1. Check the assignment instructions first, because an assignment can allow fewer file types than usual.\n2. Assignments generally accept PDF, Word (DOC, DOCX), Excel (XLSX), PowerPoint (PPTX), ZIP, images (JPG, PNG, GIF), and text (TXT, CSV).\n3. The size limit is 10 MB per file unless the upload message says otherwise. Compress images or export a smaller PDF if needed.\n4. Wait for the upload to finish, then check that it appears in **My submissions** (**Submissions** in the app) before closing the page.",
  },
  {
    category: 'technical-error', slug: 'quiz-submit-error', title: 'My quiz won’t submit or lost my answers',
    keywords: 'assessment network timer attempt autosave submit unanswered',
    body: "1. Check that every question has an answer. A quiz may not submit until all of them are answered.\n2. Keep the quiz open. If you went offline, reconnect and wait for the page to respond before choosing **Submit** again.\n3. On the website, answers you have given so far are kept in the same browser, so you can leave and pick up where you left off. Use the same browser to continue.\n4. Before starting again, check **Quizzes** to see whether your attempt was recorded. In the app, if the list says **Result unavailable**, choose **Try again**. If the problem continues, give the lecturer or TA the quiz name, time and exact error.",
  },
  {
    category: 'technical-error', slug: 'missing-notifications', title: "Notifications or emails aren't arriving",
    keywords: 'outbox push alerts inbox spam notification settings',
    body: "1. Check the bell icon in the LMS for in-app notifications. Look in your spam, junk and filtered email folders.\n2. On the website, open the menu under your name and choose **Notification settings** to check which alerts are switched on. In the app, open **Profile** > **Account and security**.\n3. Confirm the email on your account. If you sign in with AmmaWallet, verify that email in AmmaWallet.\n4. For phone alerts, allow notifications for the LMS app in your phone's settings.",
  },
  {
    category: 'technical-error', slug: 'browsers-mobile-app', title: 'Supported browsers, and the mobile app',
    keywords: 'Chrome Edge Firefox Safari iOS Android app iPhone',
    body: "1. Use a current version of Chrome, Edge, Firefox or Safari with JavaScript and cookies switched on.\n2. The LMS app is available for Android. Install it from the link your course organiser provides and sign in with the same AmmaWallet account. On an iPhone or iPad, use the LMS website in Safari.\n3. The app can save courses for offline study. See **Use the app offline**.\n4. If something is missing in the app, open the same course on the website. Some features are only on the website.",
  },
  {
    category: 'technical-error', slug: 'offline-learning', title: 'Use the app offline: save a course',
    keywords: 'offline download save course airplane mode no internet data saver lessons audio video 14 days',
    body: "1. While online, open the course in the app. In **Offline lessons**, choose **Online mode** to save only text lessons (uses little storage) or **Offline mode** to also save videos and audio.\n2. Choose **Save text lessons for offline use** or **Save course for offline use (with videos and audio)** and wait until the download finishes.\n3. Offline, choose **Open saved lessons**. You can read and listen, use **Save reading progress** and **Mark lesson complete**. Your course list still shows your progress.\n4. A saved course works offline for up to 14 days. Connect before then and choose **Sync saved lessons** so your progress counts. If offline access expires, updates not yet synced are lost and you need to save the course again.",
  },
  {
    category: 'technical-error', slug: 'offline-troubleshooting', title: "Saved lessons won't open or my offline progress didn't sync",
    keywords: 'offline reconnect expired storage full sync pending progress not completed saved course missing',
    body: "1. If the app opens on **Reconnect to your account** while you're offline, use **Open saved lessons** on that screen. Don't choose **Sign out** there: it erases your saved lessons.\n2. **Completion pending sync** means the app is holding your progress. Connect, open the course and choose **Sync saved lessons**.\n3. If the app says offline access expired, connect and save the course again. Progress that wasn't synced before it expired can't be recovered.\n4. Saved lessons belong to one account on one phone. Signing out or signing in as someone else removes them. If your phone is out of storage, free some space, or save with **Online mode** for text only.",
  },
  {
    category: 'technical-error', slug: 'support-screenshot', title: 'How to take a screenshot for support',
    keywords: 'screen capture redact Windows Mac iPhone Android',
    body: "1. On Windows use **Windows + Shift + S**. On a Mac use **Shift + Command + 4**. On a phone, use its screenshot shortcut.\n2. Capture the error and enough of the page to identify it. Crop or cover other learners' details, email addresses, balances and personal identifiers.\n3. Keep passwords, payment card numbers, authentication codes and wallet recovery details out of the image.",
  },

  // ── Course content ───────────────────────────────────────────────────────
  {
    category: 'course-content', slug: 'course-materials', title: 'Where do I find my course materials and documents?',
    keywords: 'lesson weeks resources course document reading',
    body: "1. On the website, open **My courses** and select the course. In the app, open the **Course** tab.\n2. Open the week, then the lesson. Use the week list or **Previous** and **Next** to move between lessons.\n3. Extra files and links from your course team are in **Resources**.\n4. If something named in the schedule is missing, ask your lecturer or TA in **Messages**.",
  },
  {
    category: 'course-content', slug: 'quiz-grading-retakes', title: 'How are quizzes graded and can I retake one?',
    keywords: 'marks quiz result score attempts grading retake passing score',
    body: "1. Open **Quizzes** and choose a quiz. **Before you start** shows the passing score and any certificate price.\n2. After you submit, the quiz result shows your answers next to the correct ones.\n3. To try again, choose **Retake quiz**. Your course team can tell you which attempt counts for your grade.\n4. To query a mark, message your lecturer or TA with the quiz name and question number.",
  },
  {
    category: 'course-content', slug: 'ask-lecturer-ta', title: 'How to ask my lecturer or TA a question',
    keywords: 'instructor teaching assistant messages forum class discussions',
    body: "1. For a private question, use **Messages**. Name the course and the lesson, assignment or quiz.\n2. Say what you tried and which part is unclear.\n3. For general questions that others may share, post in **Class discussions** for your course.\n4. Keep grades and personal documents in private messages.",
  },
  {
    category: 'course-content', slug: 'github-course-import', title: 'Import a course from GitHub (course creators)',
    keywords: 'github repository import draft course creator lecturer markdown backup',
    body: "1. Open **Profile** and choose **Connect GitHub** under **GitHub connection**. Give the LMS access to your course repository only.\n2. On your course page, find **Import a course from GitHub**, choose the account and repository, then choose **Import as draft**. The LMS checks the course and backs it up before creating the draft.\n3. Choose **Open imported draft** to review it. Learners can't see it until the course is approved.\n4. Importing again updates the same draft. If you edited the draft in the LMS since the last import, the import reports a conflict. Published courses can't be changed by an import.",
    published: false,
    note: 'GitHub course import is switched off in production (PR #366). Publish when GITHUB_COURSE_ENABLED is turned on in production.',
  },

  // ── Grades and submissions ───────────────────────────────────────────────
  {
    category: 'grades-submissions', slug: 'submit-assignment', title: 'How do I submit an assignment?',
    keywords: 'homework upload deadline submission',
    body: "1. In **My courses** (the **Course** tab in the app), open the assignment and read the file type and deadline requirements.\n2. Attach the file and submit it. Wait for the confirmation.\n3. Open **My submissions** (**Submissions** in the app) and check that the assignment is listed with the right status.",
  },
  {
    category: 'grades-submissions', slug: 'wrong-submission-status', title: 'My submission shows the wrong status',
    keywords: 'late pending missing grading receipt',
    body: "1. Open **My submissions** (**Submissions** in the app) and compare the status with any submission or grading message you received.\n2. Keep your file and note when you submitted it. If you already submitted successfully, ask your lecturer or TA before sending it again.\n3. When you contact the course team, give the course, the assignment and what the status should be.",
  },
  {
    category: 'grades-submissions', slug: 'grade-review', title: 'How to request a grade review',
    keywords: 'marks dispute appeal feedback regrade',
    body: "1. Open **My submissions** or the quiz result and read the feedback and rubric.\n2. Message your lecturer or TA with the course, the item and the specific mark or feedback you want reviewed. Mention the rubric point if there is one.\n3. Keep your original submission and wait for their reply before resubmitting.",
  },
  {
    category: 'grades-submissions', slug: 'late-submission', title: 'Deadlines and late submissions',
    keywords: 'due date extension timezone late assignment',
    body: "1. Open the assignment and confirm its deadline and time zone.\n2. If the LMS still accepts the file, submit it and check the status. Late penalties or extensions follow course rules.\n3. If submission is closed, contact the lecturer or TA with the assignment and any prior extension approval.",
  },

  // ── Account and profile ──────────────────────────────────────────────────
  {
    category: 'account-profile', slug: 'edit-profile', title: 'Change my name, email or profile',
    keywords: 'profile settings edit account identity display name bio',
    body: "1. Open **Profile** from the menu under your name, or the **Profile** tab in the app.\n2. You can change your display name, bio and social and contact links there.\n3. Your sign-in email and verified details come from AmmaWallet. Change them in AmmaWallet, then sign in to the LMS again.\n4. If a field is locked, ask your LMS administrator.",
  },
  {
    category: 'account-profile', slug: 'delete-account-data', title: 'Delete my account or download my data',
    keywords: 'privacy data export account deletion personal information grace period',
    body: "1. In the LMS app, open **Profile** > **Account and security**.\n2. Under **Download your data**, choose **Request data export**. One export can be made every 24 hours. Use **Refresh export status**, then **Download data export** when it is ready.\n3. Under **Account deletion**, type DELETE MY ACCOUNT to confirm. You then have 30 days to cancel. During that time you can only manage your account and export data.\n4. Save certificates and receipts first. Administrator accounts can't be deleted this way. If you don't use the app, open a support ticket under **Account and profile**.",
  },
  {
    category: 'account-profile', slug: 'certificate-missing', title: "My certificate or NFT credential hasn't arrived",
    keywords: 'badge Stellar NFT verify certificate issuance wallet minted',
    body: "1. Check that you have finished everything the course requires, including quizzes at the passing score and any certificate payment shown on the quiz.\n2. Open **Certificates** (website or app) to see issued certificates.\n3. Certificates are recorded on the Stellar network in the wallet linked to your account. Check that **Profile** shows your AmmaWallet as linked.\n4. If the certificate still doesn't appear, ask your course team to check your eligibility. Give the course name and the email you sign in with.",
  },
  {
    category: 'account-profile', slug: 'account-switched-off', title: 'My account says it has been switched off',
    keywords: 'account disabled switched off suspended blocked administrator access',
    body: "1. An LMS administrator can switch an account off, for example at the end of a programme. While it is off you can't sign in and rewards are not paid to it.\n2. If the message gives a date and time (UTC), access returns automatically then.\n3. Otherwise contact your administrator or course organiser and ask for the account to be switched back on.\n4. Your course progress and certificates are kept while the account is off.",
  },

  // ── Billing and payments ────────────────────────────────────────────────
  {
    category: 'billing-payments', slug: 'failed-payment', title: 'Payment failed or was declined',
    keywords: 'Paystack card Stellar wallet checkout reference funds certificate fee',
    body: "1. Open **Payments** and check the status of the payment before you try again.\n2. For a card payment through Paystack, check your card details and approve any step your bank asks for. For a Stellar payment, check the asset (XLM or USDC), the network and your balance.\n3. If money left your account, keep the reference and wait for the status to update before paying again.\n4. If it still fails, open a support ticket under **Billing and payments** with the reference.",
  },
  {
    category: 'billing-payments', slug: 'duplicate-charge', title: 'I was charged twice or the wrong amount',
    keywords: 'duplicate overcharge payment dispute',
    body: "1. Compare your bank or wallet record with **Payments** in the LMS.\n2. Note the references, amounts, currency and dates. A pending card authorisation can look like a second charge and usually drops off.\n3. Open a support ticket under **Billing and payments** and include those details. Never send card numbers or wallet recovery phrases.",
  },
  {
    category: 'billing-payments', slug: 'refund', title: 'Refund policy and how to request a refund',
    keywords: 'refund eligibility policy payment dispute',
    body: "1. Check the refund terms the course provider showed when you paid.\n2. Find the payment and its reference in **Payments**.\n3. Open a support ticket under **Billing and payments** with the reference and the reason.\n4. Whether you get a refund, and how long it takes, depends on the provider's policy and how you paid.",
  },
  {
    category: 'billing-payments', slug: 'invoice-receipt', title: 'Get an invoice or receipt',
    keywords: 'tax invoice payment proof download pdf receipt',
    body: "1. Open **Payments** and find the completed payment.\n2. Use the receipt download button beside it. If it says **Receipt not ready yet**, try again later.\n3. If a sponsor paid for your course, ask the sponsor for their records.\n4. For an invoice or a missing receipt, open a support ticket under **Billing and payments** with the payment reference.",
  },
  {
    category: 'billing-payments', slug: 'stellar-payment-pending', title: 'I paid in XLM or USDC but it hasn’t confirmed',
    keywords: 'Stellar transaction hash memo destination confirmation AmmaWallet',
    body: "1. Compare your transfer with the payment instructions: asset, Stellar network, receiving address, and the memo if the LMS gave one. A missing memo is the most common reason a payment can't be matched.\n2. Save the transaction hash and check **Payments** again. Matching a confirmed transfer can take a little time.\n3. Don't send a second payment while the first is unresolved. If it still hasn't confirmed, open a support ticket under **Billing and payments** with the transaction hash.",
  },
  {
    category: 'billing-payments', slug: 'paystack-pending', title: 'My Paystack card payment is stuck on pending',
    keywords: 'card callback checkout payment reference',
    body: "1. After finishing Paystack checkout and any bank approval, return to **Payments** and refresh.\n2. Compare the Paystack reference with the LMS payment, and check whether your bank shows a debit or only a pending authorisation.\n3. If you were debited and the LMS still shows pending, open a support ticket under **Billing and payments** with both references.",
  },
  {
    category: 'billing-payments', slug: 'paid-course-video', title: 'Buying access to paid course videos',
    keywords: 'paid video access buy unlock Paystack checkout locked video refund',
    body: "1. Some courses have paid videos. On the website, open the course in **My courses** and find **Paid video access**. Choose **Buy video access**, check the amount, then **Continue to Paystack**.\n2. After paying, return to the LMS and choose **Check payment**. When it says **Paid video access active**, you can watch the paid lessons.\n3. If it says payment is pending, finish Paystack checkout and check again. If you paid and still can't watch, open a support ticket under **Billing and payments** with the Paystack reference.\n4. In the app, buy access on the website first. Some videos only play on the website.",
    published: false,
    note: 'Course video checkout and protected playback are switched off in production (deploy 19). Publish when COURSE_VIDEO_CHECKOUT_ENABLED and COURSE_VIDEO_PLAYBACK_ENABLED are on.',
  },

  // ── Feedback and other ──────────────────────────────────────────────────
  {
    category: 'feedback-other', slug: 'support-response-times', title: 'How support works and response times',
    keywords: 'contact helpdesk SLA hours course team feedback ticket solved close',
    body: "1. Search the Help Centre first. If an article doesn't help, choose the category and open a ticket. Course and grade questions go to course staff. Access, technical and account questions go to LMS administrators. Billing goes to the billing team.\n2. First-response targets: four business hours for access or technical issues, one business day for account or billing, two for course or grades, and three for feedback. Business hours are weekdays 08:00 to 17:00 South Africa time.\n3. Follow your tickets in **My tickets**. When your problem is solved, choose **Mark as solved**. You can reply within seven days to reopen it, or **Close ticket** when you're done.\n4. Can't sign in? Use the contact form linked from the Help Centre.",
  },
];

/** SHA-256 of `${title}\n\n${body}` for every earlier seeded version, by slug. Revision 1 = seed run 21 Dec 2026. */
export const seedRevisions: Record<string, string[]> = {
  'cannot-sign-in': ['5839d7c6cdb5de3c68137a8b925395ae96a8e189c5942b1e934a3940b2827652'],
  'ammawallet-sso': ['9213ed79177dfe543864e1beb755e09a358fdecaacc946e65c1b9aac65cb7466'],
  'reset-password': ['58bc455bc756546723f803320948a149f74b214ec09deca8f66bf9703ac30cdb'],
  'invalid-course-code': ['ef1827e55dc0d2f91331fe7871d21929f634ec114eabf9aeeb4c3d8a6b6f39d8'],
  'missing-course': ['b44d0371a54c03d4854a13222c13ba40925b6e29992ff7a85414d16170cfa3be'],
  'too-many-attempts': ['20c0d85cfa84e024178c150ee888ea1c7934e84dc9a5facfd244e5c9c87e40d1'],
  'page-error': ['0519cb1362df49882c3e2c1724844c6dc36c3b95939a2f02a2aa3b9d5c29f8eb'],
  'video-buffering': ['d216067d3a69f165165aa7d80820e844bb5490aa5c72200a453eca4e2d18f7df'],
  'file-upload': ['cef19e509b0e7b257687621cdcb3f68c6eda9460773a59e384ef5ed23ca9e647'],
  'quiz-submit-error': ['f5072e51b2cafebfcba79e85fc7d290c9bc274cdad5107035f3fe96854504d35'],
  'missing-notifications': ['3c2cad0f2dfcaf451e17552399d1cf0d603cce867c496aa012c63479b0b6176b'],
  'browsers-mobile-app': ['12dc7a70a9ebacc51c37bb56256c94ca0977b0aa2f2ec53313313474d2c86cd4'],
  'support-screenshot': ['2007f5b40a7338799c588935abff3b183bae1413eb520071e7bd49bfe78a014a'],
  'course-materials': ['1e7665682119e257f63476a0aa449a208d2b37fcf3397f089b5b94725691df68'],
  'submit-assignment': ['8e41461e80430ce44edcb4c9301d1b73985f4b0bb1495f51d39f074a7fb8897a'],
  'wrong-submission-status': ['7c514efce9b03e9e02a1cee8f83c2902ccfe328165a0476bccadd9a5408b2d47'],
  'quiz-grading-retakes': ['b8cc73f61d77e99e7e792008f8981c2fae0b0c399e7abff1a5ec6b5f3445401a'],
  'ask-lecturer-ta': ['cea49f198f47218114fcb756cada01f81e9bde3272931741175b90a0fe43d1d5'],
  'grade-review': ['7c6d6a1e20012b6a260635280267124f6241b215d0aa9aa9cd237302d664f8aa'],
  'late-submission': ['c17038385e2e7efe598d0e6116395a952111b7e25e37089d19f852edb9a578ba'],
  'edit-profile': ['bdb291f9bb469147fa0ab4dd5e4ecf8dfc1340e020ffa10a33c55c3102ab25a8'],
  'delete-account-data': ['f2683ab75c282bbefcb5d8acc469413b751f89c2df4f60dbce14608926553d7e'],
  'certificate-missing': ['629469d8009f7cc5dd9f9e18ab6d16dbf3d65ab16ce5609ed84308b45b36e791'],
  'failed-payment': ['f8370cbc56a5e027bc1777e9658e1e2f933738aca52b21c0ee64e61c3cbef0b5'],
  'duplicate-charge': ['2e71a4776ce37f055e64bba9cb965254b8b4364f742ad9eaa309d91d00526ab4'],
  'refund': ['329cca4e1db0386a6a1d46339644e1abc75135c5a30fbb56aa3353cbc181efef'],
  'invoice-receipt': ['92bf000eaa5b94f695a8bd404499589e7d3a8a670009090b239e0df91c588e3b'],
  'stellar-payment-pending': ['dd3e324cd9fe069e9d4249873a365effbb9fd551fd31e035fdef37f39b7794dd'],
  'paystack-pending': ['27702cd10d25753bb5a7be725a57987c70099274a5635414421744a7592d8cd4'],
  'support-response-times': ['3295cd9a29d9642b92da1cbc59fd7491986092b6c15d0b7f75207f238bc2ef47'],
};
