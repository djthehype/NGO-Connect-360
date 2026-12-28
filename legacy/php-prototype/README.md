# Legacy PHP prototype (do not use)

> **This code is insecure and is kept only for history.** It is not deployed anywhere and must not be used or copied into a real project. The working application is in [`app/`](../../app/).

This is the first version of NGO Connect 360: static HTML pages plus a few PHP scripts talking to MySQL. It is what motivated the rewrite.

## Known problems (all fixed in `app/`)

| Problem | Where | How `app/` handles it |
|---|---|---|
| **Passwords stored and compared in plain text** | `login.php`, `ngoLogin.php`, `usersign.php`, `ngosign.php` | bcrypt hashes (cost 12) |
| **SQL injection**: queries built by concatenating form input | every `*.php` file | parameterised queries only, with tests that attempt injection |
| Session value used as a lookup key and no access control | `functions.php`, `function2.php` | JWT in an httpOnly cookie, role checks on every route |
| Database connected as `root` with an empty password | `connection.php` | credentials come from environment variables |
| A Google Maps API key was embedded in the pages | `index.html`, `services.html` | removed here (see below) |

## About the credentials that were here

- The database settings in `connection.php` were the default local development ones (`root`, empty password, `localhost`). There were no real database credentials in this repository.
- A Google Maps API key was committed in `index.html` and `services.html`. It has been replaced with a placeholder in the current files. Because git history keeps old versions, that key must be treated as exposed and rotated (deleting the file does not remove it from history).

## Layout

- `*.html`, `*.php` at this level: the original pages and scripts.
- `NGOConnect/`: a static site template the pages were based on.
