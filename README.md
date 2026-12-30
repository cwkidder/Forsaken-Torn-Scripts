# Forsaken-Torn-Scripts

Scripts for [Torn](https://www.torn.com), for Torn PDA and desktop browsers.

## Crimson Thread Operations

For employees of Crimson Thread. Shows a red bar on Torn when addiction costs you 10 or more effectiveness at your company. The bar goes away after a full rehab.

**Install link:** https://raw.githubusercontent.com/cwkidder/Forsaken-Torn-Scripts/main/company-addiction-alert.user.js

**Torn PDA**
1. Go to Settings > Advanced browser settings > Manage scripts and add a script.
2. Choose the remote option, paste the install link and tap Fetch, then Load.
3. When PDA shows that an update is available, accept it there.

**Desktop**
1. Install [Tampermonkey](https://www.tampermonkey.net).
2. Open the install link and click Install. Updates install by themselves.
3. Open Torn and follow the setup box to add an API key.

**What it shares:** about once a day, the script sends your Torn name, ID, the script version and the time to your company director's private list. Your API key is never shared. The director's own copy also saves the company's addiction numbers, which the director can already see in Torn, to that list and marks anyone who stays at -10 or worse for over 24 hours.

**What the API key is used for**

| Key permission | What the script reads | Shared with the director? |
| --- | --- | --- |
| User: basic | Your Torn name and ID | Yes, in the daily check-in |
| User: personalstats | How many times you have been to rehab | No |
| User: icons | Whether you have the addiction icon | No |
| User: log | Your rehab entries only | No |
| Company: employees | Your company addiction number | No |

The key is saved on your own device and only sent to Torn. The log permission could open your whole log, but the script only asks for rehab entries. On desktop you create a key with just these permissions. Torn PDA uses the key already in the app. You can delete a key at any time in your Torn preferences.
