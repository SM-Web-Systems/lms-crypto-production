# LMS GitHub course template

Create a repository from this template. Edit `course.json`, write your lessons in `lessons/`, and commit the changes to the default branch. In the LMS, open **Create course → Import from GitHub**, connect GitHub, grant access to your course repository, and select **Import as draft**.

`course.json` sets the course title, code and order. Use a unique course code made of letters, numbers and hyphens. Each module and lesson has a stable key. Keep the key when renaming or moving a lesson so the LMS can recognize it on a later update. A lesson points to a UTF-8 `.md` file under `lessons/`. Optional resource links must use HTTPS.

Only the manifest and declared lesson files are copied to the private LMS organization backup. Keep secrets, student data and private notes outside the course package. Append your own license if you intend to distribute the course.

To update a draft, push your changes, select the same repository in the LMS, and choose **Import as draft** again. Review the draft in the course editor before requesting publication.
