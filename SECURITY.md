# Security

## Report a problem

Please don't describe a security problem in a public issue. Use [Report a vulnerability](https://github.com/billcr929/BilldCAM/security/advisories/new) on this repository's Security tab, which only the maintainers can see. If that page isn't available, open an issue that says only that you have a security report, with no details, and you'll be told where to send it.

Helpful to include: the BilldCAM version, your Windows version, the steps, and the file that triggers it, if there is one.

BilldCAM is a free project looked after in spare time. There is no guaranteed reply time and no bounty. You'll be credited in the fix if you want to be.

## What counts

- A job, drawing, picture, STL, font, bit library or Fusion file that runs code, reads or changes other files, or sends anything out.
- A way for the app to read or write a file the user didn't pick.
- A problem in the installer, or in how it is built.

A file that only crashes or freezes the app is an ordinary bug: open an issue. **So is wrong G-code, but it can hurt someone.** Stop using the job, and open an issue with "Wrong G-code" in the title, the `.billd` file and the G-code.

## Versions

Only the newest version gets fixes. BilldCAM doesn't check for updates, so look at the [releases page](https://github.com/billcr929/BilldCAM/releases) now and then, or watch the repository for releases.

## How BilldCAM is meant to behave

- It works offline. It has no accounts, ads or usage tracking.
- It reads and writes only files you pick, its own folder (autosave copies and settings), your installed fonts, and, when you ask for it, Fusion's add-ins folder.
- A bug report (Help > Bugs and feedback) goes to ibilldthis.com only when you press Send, and holds only what its window shows.
- Its installer is built by GitHub Actions from the code in this repository.
