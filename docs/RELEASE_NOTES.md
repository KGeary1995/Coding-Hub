## What's new

1.133.0 lets you talk to Codex and Gemini bots from Discord, gives Gemini bots a chat of their own, and asks you less while a bot works.

- **Codex and Gemini bots answer in Discord too.** Before, only Claude Code bots did. A Codex bot asks there before every edit and before commands, and reads ordinary source files without asking. A Gemini bot only reads and answers from Discord: its edits are declined and its commands ask you first. Your own rules in Codex and Gemini CLI still apply. **If a Codex or Gemini bot already posts to Discord, it starts taking your messages there with this version.** To stop that, turn off **Talk to this bot from Discord** in its settings. Only people you paired can talk to a bot, as before.
- **A Gemini bot has a chat.** It keeps its conversation, takes routines, jobs from other bots, messages from your channels and Team room requests, and shows on the phone and on linked computers. Routines you already have stay tasks until you change them. Some things differ: it can also use your own Gemini skills, plugins and MCP servers, its routines wait while Trace is closed, and it cannot change files for agents in your channels.
- **Send a bot files from Discord.** Up to 10 in a message, 30 MB each, as if you had attached them in Trace. Programs and archives are refused. On Windows, a Codex bot asks before it reads one.
- **An approval shows what it is for.** When an agent wanted to use a tool from an MCP server, Trace showed only the start of the first thing it was given. It now shows all of it before you say yes, in Trace, on the phone and in Discord, for every agent. Trace also says when a command runs in another folder or asks for more than usual, such as the network, and when an edit replaces every match. Discord names the files of an edit, not what changes in them. What is too long for Discord, or asks for more than usual, is left for you to answer in Trace.
- **See a reply while it is written.** In Discord, a bot's answer appears in one message that grows until it is done. Your phone is told at the first words, not at the end.
- **Ask how the team is doing.** Send `team` in a bot's Discord channel to see what each bot works on, since when, and what waits. The bot that leads a team can also look for itself when you ask it, and read its teammates' last replies.
- **Fewer questions when you join in.** If you wrote to a bot while it worked on a message from one of your channels, every later step of that turn asked you, even ones it was already allowed. Now only the rest asks you, such as a push. This is for Claude Code, Codex and Hermes, which can take a message during a reply.
- **Bots remember what they learned.** A bot now starts with its newest lessons in full, about 15 to 25 of them. Before, it saw only the titles of its notes.
- **A failed check goes to the channel that made the change.** When two channels work in the same repository, or you quit right after a turn, Trace now works out whose change it was. It no longer tells the wrong one.
- **A pairing code works as it is shown.** With or without the space, in Discord and on the phone.

If you go back to an earlier Trace after a Gemini bot has had a conversation, that version cannot read the list of bots' chats, so each bot starts a new conversation there.

1.132.1 says what an update waits for, and no longer makes it wait for an automatic check.

- **An update names what holds it.** Before, Trace could only say to stop all channels, even when no channel was the reason. It now says, for example, "The update waits for CH2 · Fix login and a bot's run". Most channels hold nothing: they keep running through the restart, or start again after it on their conversation. A phone or another computer that asks for the update is told only the kinds of work and how many channels, never their names.
- **Automatic checks no longer hold an update back.** When Trace was running a project's tests after an agent's turn, **Restart and install** was refused. It now stops the check, does not call it failed and sends the agent nothing. The check runs once after Trace opens again, or right away if the update does not go ahead. Quitting Trace does the same. A check that a task's pull request waits for still holds an update, and a backup still waits for any check. This is the same for Claude Code, Codex and Gemini CLI.

1.132.0 shows what each bot run costs, and closes a few small gaps in bots and cloud sessions.

- **What a bot's work costs.** A bot's **Runs** list now shows what each run used, also for runs in its chat and in a task's channel, and its cost where the model has a known price. A line at the top adds up today and the last 7 days, its chat included. It is an estimate at the prices Trace uses everywhere, not a bill: on a plan it shows how much of it a bot uses. A task run shows its whole channel, and a run still going says "so far". This is for Claude Code, Codex and Hermes. A Gemini bot runs only tasks, so each of its runs shows its whole channel. Another agent you added shows tokens only in its chat, and Codex chat runs from before this version show nothing.
- **A bot's chat gets its level back after you quit.** If you quit Trace in the middle of a bot's routine with chats kept running, the chat stayed at the routine's lower level until you set it again. It now goes back to your level by itself once nothing runs in it, and never above what the bot may do. If Trace cannot be sure, it stays low. This is for Claude Code and Codex; other agents' chats end with Trace and start again at their own level.
- **A command in the background is counted once.** When Claude ran one side by side with another step in a cloud session, and the one in the background answered first, Trace counted it as two. It then read the session again for up to an hour after it was done, and each look uses a little of your plan.
- **Show earlier messages keeps results with their steps.** In a long cloud session, a step that never got a result could stay open, or take the result of a later one. This and the one above are for Claude Code sessions: a Codex task gives no conversation, and a Gemini remote agent is live in its terminal.

1.131.0 folds what a bot learned into a short list, and follows a cloud session's background work more exactly.

- **A bot's lessons no longer fill the page.** They begin with a line that says how many there are, then the newest three, one line each. Open one to read it whole, see where it is from, and undo it. The rest is folded by routine, ten at a time. A small "+2" says that a line holds two more lessons. Lessons that wait for you and skills a bot offers stay whole, at the top.
- **The same everywhere.** The list is in the bot's Memory, in its settings, on the phone and for a linked computer. The phone and a linked computer get the newest 20 entries, as before, and now say so. Nothing a bot learned is changed or removed, and it is the same for the bots of every agent.
- **A cloud session is followed while newer work still runs in the background.** If you wrote to Claude while one command ran in the background and it then started another, the end of the first could make Trace stop looking. It now tells them apart where Claude Code names them. This is for Claude Code sessions: a Codex task gives no conversation, and a Gemini remote agent is live in its terminal.

1.130.0 makes a cloud session in Trace easier to follow, and starts one without a silent wait.

- **A cloud session you have open keeps up by itself.** While it works, Trace reads it again 15 seconds after each look, so new steps appear about every 20 seconds. Before, it looked only a few times after you wrote, and then stopped. It stops when the work is done, when you leave the session, hide the window or lock the computer, and after two looks in a row that failed. If Claude waits for something it runs in the background, Trace looks less and less often, for up to an hour. This is for Claude Code sessions and Codex tasks; a Gemini remote agent is already live in its terminal. Each look at a Claude Code session uses a little of your plan, so leave a long one's page when you do not need to watch it.
- **It no longer pulls you down.** If you have scrolled up to read, new messages leave you where you are.
- **Each result is under its own step.** In a long Claude Code session, a long result was shown as raw text, and the results after it moved to the wrong steps. Notices from Claude Code itself, and its word that a turn was stopped, are now short notes and not messages from you, and the task you started with stays at the top. When Claude runs several steps side by side, Claude Code does not say which result is whose: Trace now says so under them, as some may be swapped. A session that an earlier Trace already read keeps its mistakes. To have it read anew, remove it from Trace and add it again by its link.
- **A start that needs an answer from you says so at once.** If Claude Code asked first whether you trust the folder, Trace missed the question and waited two minutes. It now ends the start right away, and names the question and the account to answer it with.
- **Smaller fixes for bots.** On an agent's message, a curly apostrophe in quoted text no longer gets a command declined, except where Windows PowerShell may read it. A file an added agent wants to print is also looked at from the chat's own folder. Trace now also stops a Strata chat when a tool it never asked about is announced as already finished.

1.129.3 lets a bot read parts of files while it answers an agent, and closes some small gaps.

- **A bot can show itself lines of a file.** On an agent's message nobody is asked, so Trace declines what would need your approval. That included a plain way to read a few parts of a long file (`sed -n`), which cost bots time. It is now allowed, for printing lines only, and only for files that are really in the bot's folder. A link that leads out of it shows nothing. This is for Claude Code, Codex and added agents; a Gemini bot takes no messages.
- **On Windows, an agent's message cannot reach another repository through a comma.** PowerShell makes several words of one with a comma in it, and Trace read it as one. Such a command is now declined for Codex and added agents on Windows, unless the word is in quotes. Claude Code's commands run in another shell there, which does not do this.
- **A routine uses GitHub only from the folder it started in.** A Claude Code bot's routine that runs on its own could move to another project inside its folder, and read that project's repository. Its GitHub commands are now declined there. Codex and Gemini bots ask you, as before. On an agent's message, where nobody is asked, the same now holds for Codex and added agents.
- **More model names work from the phone.** From a phone or a linked computer, an added agent's channel can now change to a model with an at sign or a plus in its name.
- **Strata asks for every change.** Trace stops a Strata chat when a tool ran without asking. A tool that had asked once could count as having asked again later, if Strata used the same ID for it. Each one now needs its own request.
- **An added agent's command is not judged by an older one.** After you stopped a reply, a new command with the same ID could be declined for the folder the old one had named.
- **Encrypting your notes on Google Drive** no longer counts an old copy as left behind when another computer had already removed it.

1.129.2 keeps your bots' own routines to the repositories on GitHub that are theirs to read.

- **A routine reads only this project's repository, and those you told it to watch.** A Claude Code bot's routine that runs on its own may use a few read-only GitHub commands without asking, such as reading a pull request. It could also name any other repository your computer can read, or print your computer's environment settings, which can include keys. Both are now declined, as they already were for an agent's message. Nobody is there to ask in such a run, so the bot says in its answer what it could not do. What your own Claude Code rules allow still runs. This needs Claude Code 2.1.319 or later: with an older one, such a routine has no GitHub commands until you update it. Codex and Gemini bots ask you in their chat or channel, so nothing changes for them.
- **A routine that watches another repository looks at the right pull request.** When something happens on GitHub, every bot is now told to name that repository. A number alone could open a different pull request, in the bot's own project.
- **An added agent's command is checked by everything the agent says of it.** On an agent's message, Trace looked only at the request to approve. A folder the agent had named before, when it announced the command, was missed.
- **A side question you go on writing while it is sent** is no longer put before itself when it could not start.
- **Encrypting your notes on Google Drive goes on** when another computer has already removed one of the old copies. It stopped there before, and went on at the next sync. No note was at risk.

A correction to 1.129.1: it said that an added agent's command is allowed only in the chat's own folder. That holds for agents that say where a command runs. Hermes does not say so, and asks only about commands it finds dangerous, so Trace cannot hold it to the folder.

1.129.1 fixes four small things in side questions and in agents' messages to bots.

- **A side question you asked too soon no longer comes back twice.** On the phone, and in another computer's chat, a **/btw** question that could not start goes back in the message box. Sometimes it was put there two times.
- **Writing in a bot's chat always makes it ask you again.** While a bot works on an agent's message it asks nobody, until you write in its chat. That did not work while one of its routines was waiting for its turn: the rest of that reply still declined everything without asking you.
- **An added agent's command is allowed only in the chat's own folder.** On an agent's message, Trace lets a bot run a few read-only commands by itself. For an added agent it now also looks at where the command would run, and declines one in another folder, or one that asks for something Trace does not know. Codex was checked this way already, and Claude Code names no folder.
- **The bot's settings say why it may not change files for agents.** A bot in a copy of the project can still be in a team of its own, for example while that team has unfinished work. The setting then said that the folder was no copy. It now gives the real reason.

The first is for the chats that have side questions: Claude Code, Codex and Hermes. The rest is for the bots that agents can message: Claude Code, Codex and added agents. A Gemini bot has no chat in Trace, so it takes no messages.

1.129.0 lets your agents and bots talk without waiting for you.

- **A message from an agent to a bot never stops for your approval.** The bot could stop halfway and wait for you to allow a command. Now it works on by itself: it reads the project, runs the read-only commands its own reviews use (on GitHub, for this project's own repository only), and answers. Anything else that would need your approval is declined at once, with a line in its chat, and the bot says in its answer what it could not do.
- **It gets no more than it had.** It may still do what it never had to ask you for: what your own Claude Code or Codex rules allow, and, for a Claude Code bot at Allow edits with safe commands on, the project's own checks, such as its tests and build. Otherwise an agent's message gets you an answer, a review or a plan, also from a bot that may edit files. To have a bot make a change, tell it yourself, or press **Send as me** when an agent asks to pass on your words. Write in the bot's chat while it works on such a message, and it asks you again as usual.
- **You can let a bot build for your agents.** In the bot's settings, under **Messages from channels**, tick **Let it change files for them, in its own copy of the project**. An agent can then give it a job: it edits, runs the project's checks and commits without asking you. It is for a Claude Code or Codex bot at Allow edits whose folder is a Git worktree, and Trace approves nothing outside that folder, no push, no merge and nothing on GitHub. An agent in a channel that Claude or ChatGPT can control gets this only while that assistant acts in the project without asking you. Two things Trace cannot hold back: what your own Claude Code or Codex rules already allow, and the code it wrote, which the checks run with the same access to your computer as any program you start. So look at its work before you use it.

- **Nothing is sent to a bot's chat in the wrong folder.** A bot's chat that an earlier Trace left open as a channel can still run in the folder the bot had before you moved it. A routine, a job or an agent's message for it is now refused, saying so, until you stop or close that channel.

It is for Claude Code and Codex bots, whichever agent sends the message. A Gemini bot has no chat in Trace, so it takes no messages.

1.128.1 makes the New channel box wider, puts the buttons of every chat in one order, and lets an agent message a bot that works in a copy of its project.

- **The New channel box uses the room there is.** The project, agent, model, permission and folder stay on one line, with **Start** beside them. A long model or account name is shortened with … when the line is full, and shown whole when you point at it. In a narrow window the choices still go onto a second line.
- **One order for the buttons, before a chat starts and after.** The model comes first, then what the agent may do, then **Add agents** and **Side question**. **Attach files** is now at the right, beside Send or Stop. A channel's settings have the model before the permissions too, also on the phone and for another computer's channels.
- **A bot in a copy of the project is within reach.** In a project that Claude or ChatGPT controls, an agent did not see a bot whose folder is a Git worktree made outside Trace, though the Bots page shows it in that project's team. It can now message, read and wait for that bot as for the others.

All of it is for Claude Code, Codex and Gemini.

1.128.0 lets an agent message your bots also in a project that Claude or ChatGPT controls through the Trace connector.

- **Agents reach your bots as they reach your channels.** An agent in such a project could not use the bot tools at all. It can now message, read and wait for the bots that assistant could reach itself: in a project it controls, on an account you gave it. The bot still treats a message as an agent's request, not yours, and asks before it edits files or runs commands. It passes nothing on to other bots. **Messages from channels** in the bot's settings must be on.
- **Agents with Full access can be messaged there too,** but only while you let that assistant work with such agents without asking you.
- **Start on the phone never guesses the project.** If the computer did not send its projects in time, Start could begin in the project open there, without showing you which. It now says so and starts nothing, and your request is kept. Pressed before the projects have arrived, it shows them first when there is more than one.

The first two are for agents in Claude Code, Codex and Gemini channels. A Gemini bot has no chat in Trace, so it takes no messages.

1.127.0 lets you choose the model and effort before a chat starts.

- **On the New channel screen.** The model and effort are beside the agent, as in a chat that is running. Trace remembers them for each agent and account, and **Default model** goes back to the agent's own setting.
- **On your phone.** **+** asks for the **Model** and **Reasoning effort** under the agent, and offers the ones you chose last.
- **On another computer.** A chat you start there offers the models that computer lists. Both computers need this version.
- **The phone's + shows only what applies.** **Project** and **Where it works** were shown even when there was nothing to choose.
- **A clock set wrong for a while** no longer leaves a team objective with extra minutes once it is set right.

The model choice is there for Claude Code, Codex and Gemini. Gemini's models have the effort in their name. An added agent's model is chosen on the phone when it takes one; on the computer it stays in the channel's settings.

1.126.3 leaves your computer's sleep out of a team objective's time limit.

- **An objective's Minutes count only while the computer is awake.** An objective with a 60-minute limit could be over in the morning because the computer slept through the night. Time asleep while Trace is open is now left out, and a restart of Trace does not lose it. Pauses still count, and so does time with Trace closed, because Trace cannot see whether the computer slept then.
- **A deleted routine leaves nothing waiting.** If you deleted a bot's routine just as its run was starting and the computer went to sleep, the run could stay "Waiting for its turn". It is now recorded as skipped.

Objectives run with Claude Code and Codex bots; Gemini bots do not take part in them. The second fix is for runs of Claude Code and Codex bots too, as a Gemini bot's runs start in a channel.

1.126.2 stops a bot's run from being cut short because the computer went to sleep, and has Google's new prices for the Gemini Flash models.

- **Sleep no longer uses up a bot's time.** A run that began just before the computer slept could be stopped as "Stopped after 10 minutes" without having worked. Time asleep is now left out, with Trace open or closed. Only the **Minutes** you set for a team objective still count all the time that passes, pauses and sleep included.
- **Nothing scheduled starts in a brief wake.** A sleeping Mac wakes for a few seconds now and then. A bot's scheduled run, or one an event starts, now waits until the computer has been awake for a minute. So does a team's daily review. Anything you start yourself still starts at once.
- **Gemini Flash prices.** Google doubled the prices of Gemini 3.8 Flash and 3.6 Flash on January 1, 2027. Trace's estimates use the new prices from that day and keep the old ones for the days before.
- **Ask keeps asking.** A channel that a bot's routine opened for its task still asks before it acts at Ask after you delete that routine or the bot.

Claude Code and Codex bots get all of this. A Gemini bot's scheduled runs have no time limit, so for them it is the wait in a brief wake, the new prices and Ask.

1.126.1 finishes two details of messaging your project's bots.

- **Send as me checks the bot once more.** Your message can wait when every bot chat is busy. If the bot was paused, or given more access or another agent meanwhile, Trace no longer sends it. It says so in the bot's chat and to the agent that asked.
- **An agent that keeps trying cannot crowd out the hand-off log.** Once a channel has sent too many messages, Trace records that once, not at every further try. The limits between bots are read from that log.

This is the same for Claude Code, Codex and Gemini channels.

1.126.0 lets the agents in your channels message your project's bots, so you no longer carry words between them.

**Messaging bots**

- **An agent can ask a bot something, and read its answer.** It sees the bots of the project its channel works in and what each is doing. It can send one a message and wait for the reply.
- **Off until you turn it on.** In a bot's settings on the Bots page, open **Messages from channels**. It also needs **Settings → Agents → Let agents see and message other channels**.
- **A message from an agent is never your word.** The bot is told it comes from an agent, and that it cannot approve anything for you. It always asks before it edits files or runs commands, whatever that bot may do on its own. Each message counts as one of its runs that day.
- **Send as me.** When you tell an agent to pass something on, such as "tell Bram yes", Trace shows you the exact text with **Send as me** and **Cancel**. Only your click sends it, as your own message, and nothing hidden can travel with it. A phone that may start and stop agents shows it too.
- **What differs by agent.** Channels running Claude Code, Codex and Gemini can all do this. A Gemini bot has no chat in Trace, so it cannot take messages.
- **Assistants outside Trace stay out.** A channel that a connected assistant, such as Duet or Dot, may control cannot message bots.
- **Long waits work.** An agent waiting for a bot, or for another channel, can wait up to 30 minutes. Until now a wait for another channel failed after 5. Turning the setting off ends a wait too: nothing more is told.

Channels that were running before the update get this once you restart them; Trace says which.

**Files named with @**

- **Text from others can no longer make an agent open a file.** Claude Code opens a file written as `@file` without asking, even one outside the project. A comment on GitHub, a failing check's log or another agent's answer could have used that. Trace now passes such an `@` on in a form that opens nothing: to bots, to a channel whose checks or pull request failed, and between the agents at a Round Table.
- **Agents and plugins cannot send one either.** A message to another channel, or a task they add, that names a file this way is refused.
- **What you type yourself works as before.** All of this is the same for Claude Code, Codex and Gemini.

**A linked Mac's screen**

- **Unlock never types on silence.** If Trace gets no answer about whether the Mac is locked, also just after its screen opens or reconnects, it types nothing and says so. If you know it is locked, enter the password again and choose **Type it anyway**.

**Daily standup**

- **An edit no longer changes how a run counts.** If you change a routine while it waits or runs, what it learns still waits for your approval when the run was given the Tasks board, also after Trace restarts.

1.125.2 gives the Daily standup more to read, and makes unlocking a Mac from your phone safer on a weak signal.

**Daily standup**

- **It reads more, and changes nothing.** It can now use releases, the project's shared memory and its open items. Trace also gives it the project's open tasks from the Tasks board, with blocked ones first. A standup you already have gets this without being set up again. If Trace cannot read the board, the standup says so.
- **What changes for a standup you have.** Agents can write task titles too, so Trace now treats a standup like a routine that reads GitHub. What it learns waits for your approval. The message it sends you says "from a run that read outside text" and shows `[link]` instead of web addresses; its full answer on the Bots page keeps them. Another bot takes a job from it only with **Take jobs from runs that read outside text** on.
- **Ready-made bots know what they may run.** With Claude Code, a routine that runs on its own could join commands in a way that was refused, and then report nothing. It is now told which commands it may use, one at a time, and says so if one is refused.
- **What differs by agent.** All three get the tasks. Claude Code reads GitHub without asking. Codex asks you in the bot's chat, and Gemini in the channel it opens. A team lead whose standup is asked in the Team room does not get the tasks.

**The phone's Screen**

- **No password on an old answer.** Unlock asks the Mac whether it is still locked. On a weak signal that answer could come so late that someone had already unlocked the Mac, and the password was typed into whatever was open. After 5 seconds the phone now gives up, types nothing and lets you try again. On the phone and in the computer's own viewer, an old answer also no longer counts once a newer one says the Mac is unlocked, and a question that gets no answer never counts as "locked". In the computer's viewer that holds for a Mac shown as locked; when Trace could not say before either, it still types the password on your word (1.126.0 narrows this).
- **What Unlock said goes away** once the Mac is unlocked.

Install it on the computer that runs your bots and on the one your phone is paired with.

1.125.1 fixes typing on your phone's Screen, and lets you unlock a locked Mac from it.

- **What you type arrives once.** With a phone keyboard that builds words up as you type, letters could reach the computer again and again, so a correct password was refused. Backspace could also do nothing. The typing field now keeps your words and sends only what changed.
- **It says when the computer is locked.** A locked Mac just showed black. Screen now says it is locked, with a field for its password and an **Unlock** button. This needs Remote Management on that Mac, with Control allowed. A Windows computer still has to be unlocked at the computer.
- **It says when typing goes nowhere.** The typing field is greyed out and gives the reason while the computer is locked, View only is on or the screen is not connected.

Install it on the computer whose screen you open and on the one your phone is paired with. It works the same whichever agent you use: Claude Code, Codex or Gemini.

1.125.0 asks you before anything starts in the cloud, and fixes seven older bugs that a test of Trace's own review bots found.

**Cloud sessions**

- **Trace asks before a start.** A Claude Code or Codex session started from the sidebar now shows a system window first, with the account, the folder and the job. Cancel sends nothing. Gemini and Cloud terminal already asked.
- **Codex's changes are not lost to a bad connection.** If Trace could not read a finished task's changes, it said there were none. It now says what went wrong, keeps the changes it read before, and lets you try again.
- **Continue on this computer keeps working.** After another new channel failed to start, it could be refused again and again. It now always uses a clean copy of the project.
- **Restoring a backup keeps your list of cloud sessions.** It came back empty before.

**Pull requests**

- **No empty branches.** If a project's main branch was renamed on GitHub and had newer commits, a finished task with nothing to send could still push an empty branch. Trace now reads the new main branch first, and says so if it cannot.
- **Ship from a fork** no longer suggests a main branch the original project no longer has.

**Phone and costs**

- **The warning that your phone can't reach this computer is right again.** A linked computer that changed networks could hide it, or set it off wrongly. Its advice now says to pair your phone again when you move Trace to another network.
- **November keeps its prices.** Use of Gemini 4 Argon, Gemini 4 Carbon and GPT-5.6 Sol before December 1 was shown at December's higher prices.

**Bots**

- **Project checks are offered only where they work.** A bot in a copy of the project could be offered a check that never ran, and its request was then kept as its finished work.

Cloud starts ask first for Claude Code, Codex and Gemini alike. Project checks are for Claude Code and Codex bots: Gemini bots take no Team room jobs, as before.

1.124.3 fixes a rare miss in Undo last turn, and five small gaps on the Bots page and in the Team room.

**Undo last turn**

- **No edit is missed.** If a file was changed in the same second Git last updated its records, and its size stayed the same, Trace could take it for unchanged. Undo then left that edit out, or refused and said files had changed. It now sees every such edit.

**Bots**

- **Undo keeps only a pause meant for that team.** When Undo gives a copy of the project its own team back, that team is paused only if you paused the main team after the removal, not because it was paused before.
- **Choosing a lead again puts the titles right.** If Trace could not save the bots while you chose a lead, choosing the same one again now fixes both titles.
- **A former lead gets its own title back,** also while the main project folder is away.
- **Stop works for a bot from another team.** Stop on a Team room job now stops that job when its bot has changed teams, and leaves the bot's other work alone.
- **Removing a team drops its waiting jobs,** also those waiting for a bot that is now in another team.

This is the same for Claude Code, Codex and Gemini. Gemini bots take no Team room jobs, as before.

1.124.2 keeps a pause and a team lead you set before pressing Undo on the Bots page, and keeps Team room jobs from getting stuck.

**Bots**

- **Undo keeps a pause.** If you removed a team, paused the bots there now and then pressed **Undo**, the team came back without your pause, so a scheduled bot could start again. The pause now stays, on the background runner too.
- **Undo keeps your choice of lead.** A lead you chose after removing a team stays its lead when the team comes back. The one exception: when Undo gives a copy of the project its own team back, a bot of that copy no longer leads the main team.
- **Team lead means it leads.** After any Undo, a bot Trace titled Team lead really leads its team, or has its own title back. A title you typed yourself is left alone.
- **Team room jobs finish where you asked them.** If a bot changed teams while it had a job and Trace restarted, the job could stay "working" or "waiting" for good. It now ends in the room it was asked in. A waiting job does not start while that room's team is paused.

This is the same for Claude Code, Codex and Gemini. Gemini bots take no Team room jobs, as before.

1.124.1 fixes Undo after you remove the lead of a copy's own team.

**Bots**

- **Undo brings the lead back.** If a copy of a project had its own team only because it had a lead, removing that lead and pressing **Undo** put the bot in the main project's team, called a lead but leading nothing. Undo now gives the copy its team and its lead back, for every agent.

1.124.0 puts a bot that works in a copy of your project on that project's team.

**Bots**

- **One team for a project and its copies.** A bot whose folder is a Git worktree used to stand in a team of its own. It is now in the main project's team, for every agent, and still works in its own folder. The team's lead can give it jobs, and pausing the team pauses it. Bots you already have join by themselves.
- **When a copy stays separate.** If the copy's team is paused, or has a lead, an inbox folder, a daily review or unfinished work, it stays its own team and the Bots page says why. If Trace can't confirm that a folder is a copy, its bot joins nothing, but the main team's pause still holds it.
- **Two bots with the same name.** The one in the copy goes by its folder too, such as **@Vera (App-copy)**.
- **Panels and daily reviews** leave out bots in a copy, because they read the main project's files.
- **Add a team** no longer offers copies, on the computer or the phone.

1.123.0 keeps your plan limits in view when a check fails.

**Plan limits**

- **The last good numbers stay.** When Trace can't read an account's limits, for example because the computer is busy, that account keeps its last reading for up to a day. It is dimmed and says when it was read and why. This works the same for Claude Code, Codex and Gemini, and each account keeps its own. A limit leaves once it has reset.
- **Trace tries again sooner.** It checks a failed account again after 1 minute, then 2, 4 and every 5, one account at a time.
- **Old numbers never set off a warning.** Usage alerts come only from a reading that just worked.

**Cloud sessions**

- **A clearer reason when one can't start in a terminal.** If the CLI did not answer Trace, it now says so. Before, it told you to update the CLI.

1.122.0 tells you when your phone can no longer reach this computer.

**Phone access**

- **Your phone can’t reach this computer.** Trace now says so on the main screen, a few minutes after it happens, with the reason: Tailscale is signed in to a different network than your phone uses, is off, or no longer passes on Trace’s address. The notice goes away by itself once it works again. **Settings → Phone and computers** says the same.

1.121.2 lets Gemini keep its Trace tools when Trace updates on Windows.

**Gemini CLI**

- **Shared memory and channel tools through an update.** On Windows, a Gemini channel that started while Trace was installing an update could be left without shared memory and channel tools. Gemini now uses copies that an update leaves alone, as Claude Code and Codex already did. On a Mac nothing changes.

1.121.1 keeps Trace answering when Google Drive is slow.

**Sync between computers**

- **A slow Google Drive no longer holds Trace.** With settings, rules, templates and usage shared between computers, Trace reads a small folder on Google Drive every 30 seconds. When Drive was slow to answer, the whole app could stop for a few seconds. Trace now fetches those files in the background first, also when you press **Sync now**.

1.121.0 puts sessions that run in the cloud in the sidebar, under their project.

**Cloud sessions**

- **Start one from New channel.** Write the job and choose **In the cloud**. It runs on the agent maker's computers and goes on with yours off. Its line in the sidebar has a small cloud. You can also add a session you already started, by its link.
- **Claude Code opens as a conversation.** Choose its access, model and effort at the start. Write to it and change its model and effort later. Its access can be changed later only on claude.ai, and a button opens it there. **Continue on this Mac** (or PC) opens a chat here with the whole conversation, in its own copy of the project.
- **There is no Ask in the cloud.** With Allow edits, Claude Code also runs commands there without asking. Plan only changes nothing.
- **Codex opens as a task with its changes.** **Apply** puts them in your project. Its model, effort and access are those of the environment you set up on chatgpt.com, and it takes no further messages from Trace. This part has been tried with a stand-in only, not yet with a real Codex cloud account.
- **Gemini's remote agent opens in a terminal,** with the model, effort and access you choose. It sees the files of its remote project, not your folder's. It too has been tried with a stand-in only.
- **It is not live.** Trace reads a session a few times after you ask something, and when you choose **Check now**. Each read of a Claude Code session uses a little of your plan and is not counted in Usage.
- The list stays on this computer: it is not in backups, sync or on your phone.

1.120.0 puts your bots and the agents you added in backups.

**Backups**

- **Your bots are in them.** A backup now holds your bots, their routines, teams, instructions and alert choices, for Claude Code, Codex, Gemini and agents you added.
- **So are the agents you added.** After a restore each one is off until you turn it on and confirm the program it runs.
- **Restored bots are paused.** Nothing runs until you turn bots back on.
- **Secrets are not.** Discord's token, webhook secrets and the web addresses results go to are left out. After a restore, set those up again. A bot's past runs, its Team room and its own folder are left out too.
- A backup made before this version has no bots or added agents in it.

1.119.0 makes a bot set to Ask really ask before it acts.

**Bots**

- **Ask means ask.** A bot set to Ask followed your own Claude Code or Codex settings, and those may allow edits or commands without asking. Now it asks before it changes a file or runs a command that needs approval, in its chat, in the tasks it starts and in its routines. What you allowed by rule in Claude Code's own settings still runs without asking.
- **A routine that runs on its own says no.** Nobody is there to answer, so what needs approval is declined, as before.
- **A routine set to Ask no longer edits by itself in a Codex bot's chat.** When the chat was at Allow edits and the routine at Ask, Codex could still change the project during the routine.
- **If Claude Code will not switch to asking, the turn is stopped** and you are told why, instead of going on without asking.
- **Gemini bots only read at Ask,** as before, because Gemini has no way to ask Trace. Agents you added keep their own way of asking.

**Backups**

- **The backup card says what is left out.** Backups have never held your bots or the agents you added. The card now says so.

1.118.0 opens a task's pull request into the right branch when a project's main branch has changed on GitHub.

**Pull requests for finished tasks**

- **The main branch GitHub has now.** When a project's main branch was renamed or changed on GitHub, Trace went on using the old one: the pull request was refused, or went into the old branch. Trace now asks GitHub each time.
- **No empty branches.** A task with nothing to send could still push a branch, when the project's main branch had never been downloaded to this computer. It now says there is nothing to send.
- **Ship asks when it cannot tell.** When the main branch it knew is gone from GitHub, **Into branch** starts empty for you to fill in, instead of with the old name.
- These were tried with real Git and a stand-in for GitHub, not on GitHub itself.

1.117.0 tells you on Discord when a bot's routine ends while Trace is closed.

**Bots and Discord**

- **A short notice while Trace is closed.** When a scheduled routine fails, the bot's Discord channel says so at once. When it finishes and its answer will be posted, the notice says that too. The answer, or the reason it failed, still comes when Trace opens.
- **It follows Tell me.** With Every run, or when the bot posts whole answers, you hear of each run that ends. With Important things you hear only of failures, because Trace has to be open to read an answer. Never stays silent, and quiet hours make the notice silent.
- **Your bot token stays in Trace.** The notice goes through an address that can post to that one channel only. Trace makes it by itself, and deletes it when it is no longer needed.
- **Not sent twice on a doubt.** If Discord gives no clear answer, the notice is not sent again, and the run's record says so.
- **For Claude Code and Codex bots.** Gemini and custom agent bots' routines wait until Trace is open, as before. Notices start once the background helper has been started anew: restart the computer after this update. They have not been tried on the real Discord yet.

**System health**

- **The channels stay listed on a busy computer.** When the computer was too busy to list its programs in 5 seconds, the page showed no channels at all. Trace now waits up to 15 seconds and keeps the last list for a minute.

**Freezes**

- **A better record.** When Trace stops responding for a moment, its record now says how much of that time it was working. A low number means it was waiting, for the disk or for memory.

1.116.0 adds System health, a live view of what your computer is using, and makes New channel one button.

**System health**

- **See what is using your computer.** System health, in the sidebar, shows memory, graphics memory, processor and graphics live, over 2 minutes, 1 hour or 24 hours, with the free disk space.
- **By channel.** Below that is how much memory each Claude Code, Codex, Gemini and terminal channel uses, with programs that run models on your computer, Trace itself, and everything else. **Stop** beside a channel ends it and keeps its chat.
- **When memory runs short,** "Low memory" shows in the sidebar, and one button stops the agents that have been idle for 10 minutes or more. It leaves those that are working or waiting for you, plain terminals and Round Tables.
- **Freezes.** It also lists the times Trace stopped responding today, and whether memory was short then.
- **Macs and PCs differ.** A Mac has no separate graphics memory, so it shows how much of the RAM graphics uses. On a PC with an NVIDIA card it shows the card's own memory and temperature. The graphics readings have not been tried on a real PC graphics card yet.

**New channel**

- **One button.** New channel now asks what kind you want: **Chat**, **Terminal** or **Round Table**. The arrow beside it is gone. It always opens on Chat, so a chat takes no more clicks than before.
- **A chat starts with your first message.** The empty chat the old menu offered is gone.

1.115.0 lets you start an agent in its own copy of a project from your phone or another computer.

**Phone and other computers**

- **Its own copy.** Tap **+** on the phone and choose **Where it works**: the project folder, or its own copy (a Git worktree), so it never touches the files another channel is changing. It works for Claude Code, Codex, Gemini and agents you added, and for an empty channel too. New channel on the computer offers the same when you start one on another computer. Both computers need this version.
- **You need not wait with the phone open.** Making a copy can take minutes where a project's packages are installed. Lock the phone, or press **Start** again: it uses the same copy and never makes a second one.
- **From the last commit.** Changes not committed yet are not in the copy. It is offered for projects in a Git repository, and one with no commit yet is told so in plain words.
- **Look at a copy's work from the phone.** Its changes, files and **Ship** open under **Project**, also for a task's worktree. Until now the phone refused them, as copies are kept in Trace's own folder. The rest of that folder stays closed to phones and other computers.
- **Copies have names.** They are listed as "site (copy 1a2b)" instead of a long ID.

Trace plugins and agents of your own are still added only on the computer itself, because both add programs that run there.

**New channel**

- **Starts where you are.** The New channel button, its shortcut and the menu beside it now start in the project of the channel you are looking at. They could start in the project you opened last, or one you had pressed **+** on earlier. On the start screen you can still choose another.

1.114.0 shows when a model or effort you change during a reply begins to count, for Claude Code, Codex and Gemini.

**Chats**

- **See when a change begins.** Change the model or effort while an agent replies, and "from your next message" shows beside the button until it counts. The chat then says it once: "Now using GPT-6 Sol, Medium." Change it back before then, and nothing is said.
- **When that is.** Another Claude model begins at the reply's next step, another Claude effort with your next message. Codex and Gemini take both with your next message. Claude's tip said that both began at the next step.
- **In a narrow tile** the words beside the button are left out, so the message box keeps its room. The button's tip and the line in the chat still say it.
- **Gemini's models have proper names.** "Gemini 4 Carbon" instead of "gemini-4-carbon", the same on the button, in the lists and on your phone.

1.113.1 makes a Claude Code bot set to Ask keep to it when it runs on its own.

**Bots**

- **Ask now means Ask.** A Claude Code bot's routine that runs on its own started in the mode set in Claude Code's own settings. With Auto set there, it could change files with nobody asked. It is now refused anything that needs approval, whatever that setting is. Routines from the ready-made bots keep the reading commands they need.
- **Your own rules still count.** A command you always allow in Claude Code's settings also runs for a bot. A rule such as `Bash(gh pr *)` lets one merge or comment, so check them before you give a bot work.

Codex bots already ran read-only at Ask, and Gemini CLI bots have no runs of this kind. A routine that runs in a bot's chat, or in a new channel, still follows Claude Code's own mode at Ask.

1.113.0 lets you choose a Round Table's agents from your phone, and fixes pull requests from a fork.

**Phone and other computers**

- **Choose who sits at a Round Table.** Tap **+** in a chat's message box, then **Round Table: add agents**. Pick one of the computer's tables, then each agent and model, who edits files and how many rounds. A discussion can have seats added and removed.
- **Any chat can start one**, a Gemini chat or an agent you added too, and any table: planner, builder and reviewer, or one of your own.
- **The same in another computer's tab**, and from your phone for a chat on another computer. Both computers need this version.

The table opens as it does on the computer: the other agents stay behind the chat, and all are taken away again if one does not start. Saving a table, and changing the seats of an open one, is still done on the computer.

**Pull requests**

- **From a fork, they now open.** With both your fork and the original project set up as remotes, GitHub's tool looked for your branch in the original and failed. **Ship** now gives it the right one, and its confirmation names the repository the pull request goes to.
- **A finished task's own pull request** stays in the repository its branch was pushed to. It is never opened in someone else's project.

**Not tested yet.** Round Tables from a real phone or between two real computers, and a real pull request from a fork: the checks used stand-ins.

1.112.0 lets you put the projects in the sidebar in your own order, and fixes ten smaller faults.

**Sidebar**

- **Drag a project to where you want it.** Take it by its name; a line shows where it goes. **Move up** and **Move down** in its menu do the same. The order is kept on this computer.
- **A project's Changes and Files show that project.** With the page already open on a channel's folder, it stayed there.
- **New channel by the keyboard.** Cmd+N (Ctrl+N on Windows) now works while the sidebar is hidden.
- **A name you type stays.** A chat's topic could replace one that read like one of your messages.
- **A finished channel on another computer.** Opened from the sidebar, it is now shown on that computer's page.

**Projects**

- **New channel here with every place taken.** It now closes a finished channel to make room, as New channel does. Before, nothing happened.

**Phone**

- **A message waiting for a reply to end is kept.** Closing the app just as it was sent could lose it.
- **The saved app opens with the phone's storage full.**
- **A removed phone stops there.** It could still connect to another of your computers in the background.

**Costs**

- **Runs from your other computers** are priced by your own day, not the day in UTC. This matters only around the day a price changes.
- **A corrected price** in a newer price list is used for the days before a price change too.

**Not tested yet.** These on a real phone, or between two real computers: the checks used stand-ins.

1.111.0 brings undo and side questions to a linked computer's channels, and gives each of Gemini CLI's skills its own switch.

**Channels**

- **Restart to get what's new leaves working agents alone.** It could stop an agent that was working if you had not read its last reply. This is fixed on the computer and on the phone.

**Linked computers**

- **Undo last turn and side questions.** A linked computer's tab now has both for its channels, as your own channels do. Gemini CLI has undo there, but no side questions, because it cannot copy a conversation. Update Trace on both computers.

**Tools**

- **Gemini CLI's skills.** **Settings → Tools** now lists them, each with a switch. Turning one off leaves out every skill of that name, in every project. It applies when a Gemini CLI channel next starts.
- **A long file path stays inside the details.** It could widen them past the window's edge and push their switches out of sight.

**Assistants**

- **Your yes covers one project.** If a stopped channel moves to another project while an assistant waits for your answer, your yes no longer starts it there.
- **Two new channels at once.** When an assistant asked for two channels at the same time, one could be left stopped.
- **One more kind of password is hidden.** A Basic sign-in header is now always blanked before an assistant sees it.
- **Restoring a backup keeps assistants connected.** It used to turn the Trace connector off.

**Not tested yet.** Undo and side questions between two real computers, and these changes with real agents: the checks used stand-ins. Turning a skill off was checked against Gemini CLI's own list of skills.

1.110.0 lets you undo a turn, ask a side question and change another computer's channels from your phone.

**Phone**

- **Undo last turn.** A channel's **Channel** sheet now has **Undo last turn**, and **Redo** after it, for agents working in a Git repository. It asks first, saying how many files change and which other agents work in that folder.
- **Side questions.** **+** in a chat, or `/btw` and your question, asks the agent something without adding it to the conversation. The answer stays apart unless you press **Add to chat**. This works for Claude Code, Codex and Hermes Agent chats. Gemini CLI cannot copy a conversation, so it has none.
- **Another computer's channels.** Start, stop, restart, close, duplicate and change the settings of a channel on a computer linked to the one your phone is paired with. **Can start and stop agents** on a phone now covers those channels too. Update Trace on both computers for undo and side questions there.
- **A second request is kept.** Closing **+** while an agent was still starting, and writing another request, could erase it once the first had started.

**Chats**

- **The agent is told about an undo from any device.** It used to be told only if your next message came from the computer, not from a phone or a linked computer.
- **Room to write in a narrow channel.** In a small tile, the message box now has its own line. Before, the buttons beside it could squeeze it until its words no longer showed.

**Not tested yet.** These on a real phone, with real agents, or between two real computers: the checks used stand-ins.

1.109.0 makes the phone app better for working away from your desk.

**Phone**

- **Start work in one step.** **+** asks what you want done, in which project and with which agent. **Start** opens the chat, starts it and sends your request. If the agent cannot start, the phone says why and keeps what you wrote. New work starts on **Allow edits**. The phone needs **Can start and stop agents** on.
- **Know when an agent finishes.** **Also when an agent finishes** is a new switch under **Alerts**, off until you turn it on for that phone. You get a notification once a finished reply has waited 15 seconds with nobody looking at it. It names the channel and never quotes the reply.
- **What you type is kept.** Words you have not sent stay on the phone when the app closes, in chats, in a terminal channel's message box and in **+**. They are deleted once sent, when you unpair the phone, and after 14 days. Photos are not kept.
- **Restart to get what's new** shows on the phone too, for channels that kept running through an update. It asks first, and leaves alone any channel that is working or waiting for you.

**Not tested yet.** A finished alert arriving on a real phone, and starting work with the real agents: the checks used stand-ins.

1.108.0 tells you when an open channel needs a restart to get something new from an update.

**Channels**

- **Restart to get what's new.** Channels can keep running while Trace updates, but their agents then miss anything new that Trace gives agents only as they start. A notice now names those channels and what they lack. **Restart** asks first, then starts each again on its own conversation. It leaves alone any channel that is working or waiting for you.
- **It speaks up only when it matters.** An update that brought agents nothing new says nothing, and a notice you close does not come back for those channels.

**Tools**

- **Trace's own skill is listed.** **Settings → Tools** now shows `watch-and-listen`, the skill that lets agents watch and listen to videos, for Claude Code, Codex and Gemini CLI. Trace gives it to them as they start, so it is not in your own skill folders. One switch covers all of them: **Settings → Agents → Let agents watch and listen to videos**.

**Not tested yet.** Restarting a real chat from the notice: the checks used a stand-in for Codex in a terminal.

1.107.1 keeps past days' cost estimates right when a provider changes a price.

**Usage**

- **Each day keeps the price it had.** Trace used to work out past days again at the current price. Google doubles the price of Gemini 3.8 Flash and 3.6 Flash on January 1, 2027, so December's use of them would have shown at twice its cost.
- **The new price starts on its day** without a restart. A price you entered yourself is still used for every day.

1.107.0 adds chats with a local model, for people who use the Strata app.

**Strata (local models)**

- **Strata chat** talks to the model that the Strata app has loaded on that computer. Add it in **Settings → Agents → Add an agent → Ready-made**, then start one from the menu beside **New channel**. Trace offers it only where Strata is installed, so nothing changes for anyone else.
- **It works on that computer.** The chat has no web search, no shared notes and no channel tools. A command you approve can still use the internet, and a Round Table shows the conversation to the agents you add.
- **It follows the permission level you choose.** By itself, Strata's agent changes files without asking. Trace makes it ask, sends nothing until that check is running, and stops the chat if a tool gets past it.
- **Use it from your other computer or phone.** **Strata chat** is under **+ Channel** on a linked computer's page and on a paired phone. The model, your files and the conversation stay on the computer that has Strata. Update Trace on both computers.
- **You need enough memory for the model.** A Mac with 16 GB could not load Qwen4 35B Compact.

**Linked computers**

- **Any agent that is only a chat** can now be started from a linked computer's page. Before, that page left such agents out.

**Not tested yet.** A real model's answers, and Strata on Windows: the checks used Strata's own agent on a Mac with a stand-in for the model.

1.106.0 asks before a project's memory first goes to Google Drive, and can encrypt the notes there.

**Shared memory**

- **Trace asks before a project first syncs.** A project that is not on Google Drive yet stays on this computer until you press **Sync it** in the notice or on the Memory page. **Keep it here** keeps it off Drive for good. Closing the notice sends nothing and does not ask again. Projects already on Drive go on as before.
- **Encrypt notes on Google Drive** is a new switch in **Settings → Memory and rules → Shared memory notes**, off until you turn it on. Each note of every project is then encrypted on this computer before it goes to Drive, and the plain copies there are replaced. Your agents read and write notes as before.
- **Update Trace on your other computers first.** An older version cannot read encrypted notes and puts its plain ones back.
- **Save the recovery code** when you turn it on, in a password manager or on paper. If every computer and the code are lost, the copies on Drive cannot be read again.
- **Each other computer needs the key** before it syncs again. **Get the key from my other computers** makes Trace ask on the computer that has it, and someone there must press **Give the key** within 2 minutes. You can also type the recovery code. A phone or an assistant never gets the key.
- **Not encrypted:** project folder names, the dates and sizes of notes, the notes on your computers, and the AI-Coding-Hub-Sync folder.

**Not tested yet.** Real Google Drive, and two real computers: the tests use a folder and a second Trace that stand in for them.

1.105.0 lets you keep a project's memory out of Google Drive, and blanks patient numbers in new notes.

**Shared memory**

- **Keep this project's memory on this computer** is a new switch for each project, in **Settings → Memory and rules → Shared memory notes**. Use it for work with patients, clients or anything else that should not be in Google Drive. Trace first brings over any notes that only Drive has, then takes the project's copies off Drive. Google keeps deleted files in its Trash for up to 30 days.
- **Your other computers stop syncing that project too**, and keep the notes they have. **Update Trace on them first**: an older version puts its notes back on Drive, until this computer's next sync takes them off again.
- **A copy that differs from the one here stays on Drive**, and Trace tells you how many did.
- **Patient numbers are blanked in every new note**, whether Claude Code, Codex, Gemini or you wrote it. A number after "MRN", "chart" or "patient" becomes ######. Names, dates and numbers without such a word are not found, so use the switch as well for projects with patient information. Notes saved before are not changed.

**Not tested yet.** Two real computers sharing one Google Drive. The tests use a folder that stands in for it.

1.104.0 lets a connected assistant work while you are away, in the hidden preview of the Trace connector. Nothing changes for you unless you set the connector up.

**Trace connector (preview, hidden)**

- **Works without me** is one switch for each assistant. While it is on, the assistant messages, starts, stops and opens agents without asking, in every project where it has **Read and control**, agents with Full access included. It stays on until you turn it off, disconnect the assistant, or its 90-day sign-in ends. **Pause** still stops everything at once.
- **It is off until you turn it on**, and Trace says first what it gives up. With it on, nothing stands between what the assistant writes and your computer: a web page or mail that misleads it could have files changed, deleted or sent away.
- **Your earlier choices come back** when you turn it off: which projects ask, and whether it may act on agents with Full access.

**Chats**

- **A chat that an assistant, another channel or a plugin starts is named after its message**, not after the line Trace puts above it.

**Settings**

- **Drive folder ID**, a note for yourself under Advanced, starts as "not-set" on a new install. Trace does not use it.

**Not tested yet.** The switch with the real Claude and ChatGPT apps.

1.103.0 shows the suggested next message inside the message box.

- **The suggestion is greyed inside the empty message box**, as in Claude's and ChatGPT's apps. It used to stand on a line of its own above the box. Press **Tab**, or the small **Tab** button in the box (**Use** on a phone), to put it there, then edit or send it. Nothing is sent by itself.
- **It gives way as soon as you type.** A click elsewhere in the box only puts the cursor there.
- **It works the same** on the computer, in another computer's chats and on the phone, and for every agent that suggests a message: Claude Code, and Codex and Gemini once you turn on **Settings → Agents → Also in Codex and Gemini chats**.

**Not tested yet.** A real phone. The tests stand in for one.

1.102.0 lets agents watch and listen to videos, takes files of any kind, and lets you change a chat's model and effort while it runs.

**Videos and recordings**

- **Give any agent a video and it goes through it frame by frame**: Claude Code, Codex, Gemini, agents you added, and bots. Every frame is read, and each one that differs is put in front of the agent with its time, so something shown for a single frame is not skipped. Words, how they are said, and other sounds are listed beside the pictures.
- **Long videos use a lot of your plan.** The agent gets an overview first, then goes through every frame part by part. Before a very long one it says how much there is and asks.
- **It needs ffmpeg and Python** on that computer, and asks before installing either. Hearing words needs a Mac with macOS 26 and Apple's command line tools. On Windows it reads captions, and only Gemini hears the sound.
- **Turn it off** in **Settings → Agents → What agents may do → Let agents watch and listen to videos**.

**Chats**

- **Change the model and effort from the message box**, while the chat runs. Claude Code switches at once, Codex and Gemini from your next message.
- **Attach files of any kind**, not only pictures, up to 10 a message: with the paperclip, or by pasting or dropping them. It works in every chat, on the start screen, on the phone and in another computer's chats.
- **The message box is bigger**, on a row of its own, with **Add agents** under it.
- **A chat keeps running through an update after a very long reply.** One very long reply used to end the record Trace takes a chat up from, so the chat was started again.
- **A terminal's turn ends when it should** after you answer a question on its screen.
- **A Round Table's controls stay in view** when you choose an agent's own conversation. In some window sizes they folded away, with the way back in them.

**Not tested yet.** Attached files in a chat on a real Windows computer, and agents watching a video there. An agent can still misread a small picture, so ask it to look again at anything that matters.

1.101.0 makes the sidebar quieter, names chats by what they are about, and lets you remove a computer you no longer use.

**The sidebar**

- **One line for each channel.** Its agent's mark, what it is about and, at the end, its state when that says something (Working, Replied, Failed, Stopped), or when it last replied. Point at it for the agent, the account and its full name. An empty project is one dim line; click it to start a channel there.
- **Chats are named by what they are about**, in a few words, instead of by their first message. The name is made after the first reply and looked at again every five messages. A name you typed is never changed. Claude Code makes its own names. For Codex and Gemini, turn on **Settings → Agents → Also in Codex and Gemini chats**; those names use a few tokens, counted with the chat's.
- **Needs you says what is asked**, beside the project.
- **A notice when an agent needs you** shows again while the sidebar is open, unless the channel is already on screen. Since 1.99.0 it showed only with the sidebar hidden.
- **Search is a small icon at the top.** Ctrl+Shift+P (Shift+Cmd+P on a Mac) opens it as before.

**Settings → Phone and computers**

- **Remove a computer that is not linked** from Other computers. One you had unlinked, or never linked, stayed on the list for as long as its address was in your Google Drive folder. **Remove** takes it off on this computer only. Nothing in Drive is deleted, and the usage it recorded still counts. **Show removed computers** puts it back.

**Usage**

- **Agent names and totals no longer overlap** in By agent, and the rows under it say plainly what they count: sessions at 80% of their context window or more, and median usage.

**Not tested yet.** The names and the notice with real work over a full day.

1.100.1 opens the phone app without waiting for a computer that is off.

- **No more wait for a computer that is off.** The phone app belongs to the computer you added it from. While that computer was off, every open waited for it, and so did every channel you opened: often 10 seconds or more before another computer was asked. The phone now asks the computer it last reached first. If there is no answer in 1.5 seconds, it asks the next one too, and uses whichever answers first.
- **The app itself opens almost at once** while its computer is off, from the copy saved on the phone.
- **Add the app from the computer that is usually on.** Alerts and new versions of the app come only from the computer you added it from, so an app from one that stays off does not get this fix. **Settings → Phone and computers → Phone access → Pair a phone** on the other computer, then remove the old app from the phone. Turn on **Can start and stop agents** for the new pairing, and alerts in the new app.

**Not tested yet.** The time on a real phone. The tests stand in for a computer that is off.

1.100.0 makes the sidebar easier to get around in and shortens Phone and computers. It was never published by itself: 1.100.1 is the first version with it.

**The sidebar**

- **Right-click a channel, a project or another computer's channel** for what you can do with it, such as rename or close. The ⋯ button on the line opens the same menu, and so does Shift+F10.
- **Remove a project from the sidebar**, with the project's own menu. Its files are not touched. Stop its channels first; a project with bots stays.
- **The pages are back in sight.** Tasks, Changes, Files, Bots, Usage and History are at the top of the sidebar instead of under More. **Projects** opens the Projects page, and the button beside it opens a folder.

**Settings → Phone and computers**

- **Much shorter.** Each card explains itself until it is set up. After that it shows your phones, computers or assistants, with the rest under **How this works**.
- **The Google Drive folder and Sync between computers are one card**, after Other computers.
- **Corrected words.** A paired phone can only watch until you turn on **Can start and stop agents** for it. The page and Help said any paired phone could type. Help also said computers could link without a code; every link needs one.

**Trace connector (preview, hidden)**

- **Assistants take one line each.** Open one to see its projects, each with a menu for what it may do and one for whether it asks you first. Before an assistant stops asking, Trace says what that gives up and waits for your yes. What assistants are allowed to do has not changed.

**Not tested yet.** The sidebar with two real computers.

1.99.0 gives Trace a sidebar with your projects, lets you start a channel by typing what you want done, and keeps chats going through an update.

**The sidebar**

- **Everything is grouped by project.** The sidebar replaces the tabs at the top and most of the bar at the bottom. Each project lists its channels, with what each is about, its state and its agent. Click a channel to see it large, or use the grid button to see all of them.
- **Needs you is at the top.** Whatever waits for you moves there and goes back once you answer: channels and bots, on this computer and on your other connected ones.
- **Plan limits and today's usage stay in view** at the foot of the sidebar.
- **Start by typing.** **New channel** (Ctrl+N, or Cmd+N on a Mac) asks what you want done. Pick the project, agent, account and permissions under the message, then press Enter. Trace remembers your choices, except Full access. The menu beside it still has terminals, chats and Round Tables.
- **Start on another computer.** With another computer connected, choose it in New channel. The channel uses that computer's own account and works in the project's folder.
- **Mark finished.** This stops a channel and puts it away under its project, with Undo. Write to it to bring it back. When all twelve places are taken, a new channel closes the one you finished longest ago; its conversation stays in Session history.
- **Bots** have one line in their project. **Changes**, **Files**, **Tasks**, **Bots**, **Usage** and the other pages are under **More**.
- **More room.** The button at the top hides the sidebar.

**Chats through an update**

- **New versions of the background part are used at once.** The part of Trace that keeps channels running also kept running itself through updates, so 1.98.0's fix for long chats was not used until you restarted the computer. New chats now use the new version straight away. Channels that were already running stay on the old one until they end.
- **A chat that is cut off goes on by itself.** If Trace cannot pick up a Claude Code or Codex chat after an update, it starts it again and asks it to continue. Before, the chat waited until you wrote to it. Gemini chats already did this.
- **The update question is accurate.** It no longer says "Keeps running" for a chat that will be started again. On a Mac, do not open Trace while it installs: that stops the install. It opens by itself.

**This update** can still start your longest chats again, one last time. They are then asked to go on.

**Not tested yet.** The sidebar with two real computers, and a real update with chats at work.

1.98.0 keeps long chats running through updates, keeps your computer reachable from your phone, and gives the Trace connector accounts and fewer approvals.

**Do this once after updating:** choose **Stop all channels and quit**, then open Trace again. Until then, channels that kept running through the update still have the old limit on long chats.

- **Long chats keep running.** A long Claude Code or Codex chat often came back with "Trace could not take it up" and 32 MB in the message, and its reply was cut off. Trace now clears a chat's record at quiet moments, so its length no longer matters. Only a single stretch of more than about 28 MB of work without a pause can still pass the limit. Gemini chats do not keep running while Trace is closed, so they never had it.
- **Your computer stays awake for your phone.** A Mac could fall asleep a minute after its last agent stopped, and the phone then only said "Reconnecting". While it is plugged in and a phone is paired with phone access on, or an assistant is connected, Trace now keeps the computer from sleeping by itself. The screen still turns off. On battery or with the lid closed it sleeps as usual. Turn it off with **Keep this computer awake while it is plugged in** under **Settings → Starting and quitting**.
- **The phone's message box stays on screen.** A long conversation could be scrolled past it, over blank space.
- **Sign-in errors name the account.** When a Claude Code, Codex or Gemini sign-in runs out, the message now says which account it was and where to connect it.
- **New Claude Code and Codex screens are read again.** A task sent to a new Claude Code terminal could be typed into one of its startup questions and lost. After a request was declined, a channel could stay on **Needs you** and hold messages back.
- **Leave a terminal with Cmd+F6 on a Mac.** macOS uses Ctrl+F6 for itself.
- **Channels have one name everywhere.** A channel in the open project was called "Claude Code" on your phone, in alerts and by other agents, while its tile showed the project. All now use the tile's name.

**Trace connector (preview, hidden)**

- **Accounts.** Claude and ChatGPT see which account each agent is on by its name, such as Work or Personal, never its email. They can open a channel on the account you ask for, and you can keep each of them to some accounts.
- **Fewer approvals.** **Don't ask me** can now cover agents with Full access too, with a switch of its own for each project. It is off until you turn it on. With it on, nothing stands between what the assistant writes and your computer: a web page or mail that misleads it could have any command run.
- **For the account option,** publish the relay again and start a new conversation in Claude or ChatGPT. Without that, the rest works as before.

**Not tested yet.** A real long chat through a real update, a real phone with a computer left idle for hours, and the connector's new parts with the real Claude and ChatGPT apps.

1.97.0 carries a hidden preview of the Trace connector, which lets Claude or ChatGPT work with your agents from their own apps. Nothing changes for you unless you set it up.

- **Trace connector (preview, hidden).** Claude and ChatGPT can read what your agents reply, and message, start, stop and open agents, in the projects you choose. Each action waits for your yes, on the computer or on a paired phone. It is off, does not show in Settings and connects to nothing until it is set up by hand, with a relay in your own Cloudflare account. It is being tried by one person first. How it works and what its limits are: `docs/plans/trace-connector.md` in the source.
- **Keys that were cut off.** Where Trace takes keys and passwords out of text, such as what a bot learns, it now also takes out a private key whose last line is missing.

**Not tested yet.** The real Claude and ChatGPT apps have signed in to the connector, and have not yet controlled an agent through it.

1.96.0 stops agents from running commands in your plain terminals, and leaves the shared rules in place in projects that share their `CLAUDE.md`.

- **Agents can no longer message a plain terminal.** With **Let agents see and message other channels** on, an agent could send a message to a plain terminal, whose shell could run it as commands. Trace now refuses it and tells the agent why. This covers Claude Code, Codex and Gemini CLI. They can still message each other's channels. A Trace plugin you allowed to send messages can still type in a terminal.
- **Shared rules stay in a `CLAUDE.md` that Git tracks.** When a folder above already gave Claude Code the rules, Trace could take them out of the project's own `CLAUDE.md`. Committed, that also took them from your other computers and teammates. Trace now keeps them there and up to date. Claude Code then reads the rules twice in that project on this computer. `AGENTS.md`, which Codex reads, always kept them.
- **If a project already lost its rules.** Trace does not put them back by itself. Restore the project's `CLAUDE.md` from Git, and the next start keeps it current.

1.95.0 lets every agent at a discussion Round Table do part of the work, and runs up to twelve agents and terminals at once.

- **Everyone does their part.** In a discussion table's setup, or under **Seats**, set **After the discussion** to **Everyone does their part**. The agents agree on who does what, then all work at once, each in its own copy of the project. The agent that leads the table then combines the work in your project folder. **One agent does the work** stays the default.
- **What it needs.** The project must be a Git repository with at least one commit. Files Git ignores, such as `.env`, are not in the copies. It uses more tokens than one agent working alone.
- **Unfinished work is kept.** If you press **Stop** before the work is combined, each agent's changes are kept as a commit in your repository, on no branch, and the thread names it.
- **Switching an open table.** The other agents start again and get the latest messages, not the whole conversation. The leading agent keeps its conversation.
- **Up to twelve channels.** The limit was eight. Each agent at a Round Table takes a place, and a table still seats at most eight. In the grid, nine or more channels sit in three rows; a small window scrolls. Each agent uses memory, so how many run well depends on your computer.
- **See how many places are taken.** The status bar shows a count such as **8/12**. In a wide window it also says how many are agents inside a Round Table, which have no tile of their own; in a narrower one, point at it. It turns bold when all twelve are taken.
- **One more shortcut.** Alt+9 (Cmd+9 on a Mac) focuses the ninth channel. Reach channels 10 to 12 from the command menu or the status bar.
- **If you go back to an older version.** An older Trace cannot open a workspace saved with more than eight places taken. It offers its newest layout backup instead. Close channels until eight or fewer are taken before you go back.

**What was tested.** On a Mac, real Claude Code, Codex and Gemini agents shared one small job at a Round Table, and the result ran. Larger jobs, real agents sharing work on Windows, and twelve real agents open at once have not been tried.

1.94.0 lays out another computer's tab again, corrects Claude cost estimates that read too high, and fixes a bot routine that could run with more access than you gave it.

- **Find your way around another computer.** Its tab now has one row of views: Channels, Bots, Project, Tasks, Memory, History, Usage, Settings and Screen. **Bots** lists its teams and bots with what each is doing. Beside the list you see a team's room, or one bot's **Chat**, **Overview** and **Skills**. In a small window the list comes first. **Refresh** keeps a message or skill you are writing.
- **Bot routines stay at their own access level.** A routine's message that was sent late could run at the chat's level, Full access included. It now stays at the routine's level.
- **Claude estimates come down where they were too high.** Claude Code's subagents write to a cheaper five-minute cache, which Trace priced as a one-hour one. Days already counted keep their old estimate. If you go back to an older Trace, it starts its daily counts over.
- **Costs for Gemini Helium.** Usage of Google's new model now shows an estimate. All built-in prices were checked on December 23.
- **Ready for Google's January price change.** From January 12, 2027, Google charges 1.25 times the input price for what Gemini 4 models write to the cache. Gemini CLI does not report those tokens, so Trace estimates them from that day on. Earlier usage keeps its price.
- **Start channels again after an update.** When an update installed as you quit leaves channels stopped, the notice has **Start them again**. Each goes on with its conversation.
- **Turn an added agent off without removing it.** Open its page and choose **Turn off**. Channels already running go on. **Turn on** asks you to confirm its command again.
- **Task pull requests push only what was checked.** A commit another program adds at the last moment is no longer pushed with it.
- **Easier to read terminals.** With **Higher contrast** on, terminal text is raised to a contrast of at least 4.5:1, which can change a CLI's own colors. With it off, each CLI keeps its colors.
- **Round Table says who does the work.** At a discussion table only the seat that edits files works once the discussion ends. The seats could still plan to share the work, and the other parts never started. They are now told before they discuss, and the setup panel, the bar and Help say it too. To share work between agents, give each its own channel.
- **Clearer messages.** A Discord bot whose chat fails before it takes your message says so after 30 seconds. **Ship** names the channels in its way. A Codex bot's settings say that at Ask it can still read files outside its folder.
- **Smaller fixes.** **Undo** in Settings leaves the list once the setting is back, and Escape clears letters typed in a number field. The folder button stays visible on very narrow tiles, and the phone's chat box has room on very narrow screens. If a restart to install an update never happens, Trace takes new work again after 10 minutes.
- **Security updates.** Several bundled packages were updated for published advisories. The herdr-core trial has ended, so `CODING_HUB_HERDR` no longer does anything.

**Not tested yet.** The new Bots view was tested against a simulated computer, not a second real one.

1.93.0 adds reasoning effort controls for each Round Table and Hierarchy seat and lets team leads review four read-only Git checks.

- **Choose how much effort each seat uses.** In Round Table or Hierarchy setup, set **Reasoning effort** for each Claude Code or Codex seat. Saved presets remember your choices. If you start from an existing chat, it keeps its current model and effort. To change them, open **Seats** while the table is idle. For Gemini, choose a model variant with the thinking level you want.
- **Let the team lead review project checks.** On desktop, open the team lead’s **About** tab. Under **In the team**, enable file review, then enable read-only Git checks and confirm the project. During delegated work, a teammate can ask the lead to approve a Git status check, a list of tracked files, the current commit, or a whitespace check. This option is off by default. It gives the lead no authority to approve shell commands or merge pull requests.

1.92.0 adds account-aware model lists and a preview of Docker terminals, isolated bot routines and cloud checks.

- **See models for the account you chose.** Gemini channel and bot settings use the selected login, including on paired devices. Named Gemini accounts require `agy` 1.6.1 or later. New Round Table seats use the lead’s account when they share its provider. Other providers use their own default login.
- **Try a terminal in Docker.** In a fresh desktop terminal, open **Engine settings → Docker sandbox**. Sign in separately for each project and provider. Trace copies the latest Git commit, leaves local changes behind and discards edits to the copy on exit. The login volume persists and project code can access it. Use trusted projects only. Offline mode disables network access, including hosted model requests.
- **Run a bot routine in Docker.** Choose **Run in Docker** for a standalone Claude or Codex project routine at Ask or Allow edits. This applies to one run. Both Docker features require the [local image setup](https://github.com/KGeary1995/Coding-Hub/blob/7225a2762c8401d51871af9002eca626d96a87f8/docs/development.md#sandbox-validation).
- **Check combined Team Objectives in the cloud.** E2B and Vercel Sandbox are optional. Each attempt sends the entire staged project snapshot, including any committed secrets, to the chosen provider and may incur charges. Internet access inside the sandbox starts off. Review the destination before confirming.
- **Use Codex Cloud tasks.** If your CLI advertises the `cloud` command, you can browse and submit tasks, check status and view changes. CLIs with `--cloud` keep their interactive sessions.

**Preview limits.** Local Docker was tested with synthetic projects. Live provider sign-in, authenticated bot runs, E2B and Vercel checks, and Docker over SSH to a separate machine still need verification.

1.91.1 adds reasoning effort controls for channels and bots, fixes the Claude chat header, and introduces offline Docker workers for Team Objectives.

- **Choose reasoning effort.** In Engine settings, select a level for a stopped Claude Code channel. In Bot settings, choose a level for each Claude Code or Codex bot. Leave CLI default selected to keep the provider’s settings. Existing bots keep their defaults.
- **See Claude’s current effort.** When Claude Code confirms a change such as `/effort high` in a running chat, the header updates for that session.
- **Run Team Objective commands in Docker.** Enable reviewed source edits and choose Offline Docker workers. Workers run commands on filtered copies of tracked source files without network access or host mounts. The local CLI sends context and selected output to your provider. The team lead reviews proposed edits before they reach the worktree. You still decide when to merge. This optional workflow requires local Docker and the `node:22-bookworm` image.

1.91.0 adds a preview of provider-hosted terminal sessions and finds Claude models for each account.

- **See new Claude models automatically.** Channels, bots, Round Table and phone settings use the models Claude Code reports for the account. If it cannot list them, Trace keeps a fallback list. Existing selections stay in place. Cost estimates now include Opus 5.6 and Sonnet 5.6.
- **Open a cloud terminal.** In a fresh Claude Code, Codex or Antigravity terminal channel, open Engine settings → Cloud terminal. Start a hosted session or reconnect by ID after confirming the account, folder and destination. Antigravity can create a separate remote project. Support depends on the installed CLI and provider account. Regular Start stays local.

1.90.0 lets a bot team build on each other’s work, test the result in Docker and send one draft pull request.

- **Combine related changes.** In the Team room dashboard, allow reviewed source edits and choose one combined worktree. Each job sees the edits approved so far. The lead reviews the full change before Trace opens an optional draft. You decide when to merge.
- **Check the reviewed code in Docker.** For npm projects, choose local Docker or a trusted SSH context named `trace-cloud`. Pull `node:22-bookworm` on that engine first. The engine receives the tracked snapshot, including any committed secrets. Agent sign-ins stay on your computer. Test network access starts off.
- **Let the team fix a failed check.** Allow up to three attempts to repair a failed typecheck or test. Each repair goes through review and a fresh check. Docker workflows require passing checks on the exact revision sent for a draft.
- **Reuse settings and review past runs.** Save workflow profiles, set limits on elapsed time, idle time and estimated cost, and open **Runs** to see job results, changed files and review decisions.
- **Follow work from your phone.** Open **More → Bots** to see progress and check results. Phones with **Can start and stop agents** can pause, resume or cancel an objective. Start new objectives on the computer.
- **Diagnose failed npm checks.** Trace points out missing dependencies or changes to project setup that may explain a failure.

1.89.2 makes bot teams easier to scan on a phone and shows default reasoning levels.

- **Find a bot and open its chat.** Search by name, role or provider. Open the Team room above the roster, tap a bot for its schedule and settings, or choose Manage for team controls. Requests and unread counts stay visible.
- **Read channel usage on smaller screens.** Model, context, token count and cost can wrap. Chat gives Compact and Keep separate touch targets and reclaims space after the keyboard closes.
- **See the reasoning default.** The Codex picker shows the default level when the CLI reports it. Chat headers distinguish a known default from a level reported by the session.

1.89.1 raises the Team room job limit for larger projects.

- **Delegate up to 128 jobs per request.** The previous limit was 24. A team lead can assign up to six jobs per reply over eight rounds of handoffs. The eight active chat slots and each bot’s daily budget stay the same.

1.89.0 adds team objectives and fixes a long wait when reopening large Codex conversations.

- **Resume large conversations.** Trace asks Codex to skip sending a second copy of the saved history. If the opening reply still exceeds the safety limit, Trace reports it immediately.
- **Give a project team an objective.** Open the Team room dashboard to set limits, choose optional fallback accounts and follow assignments. The lead reviews project checks and proposed edits. Each writing job gets a separate Git worktree. Draft pull requests are optional. You keep merge approval.
- **Recover work.** Progress survives a restart. Trace retries stalled objective calls, waits through quota limits and asks for help if a delivery might have been interrupted.
- **Check performance before restarting.** Inspect recent stalls, window and bot resource use, and which jobs block an update or resume afterward.

1.88.1 doubles the number of bot chats that can run at once and makes busy Team rooms faster to resize.

- **Run up to eight bot chats at once.** Your teams share eight bot chat slots, up from four. Your eight workspace channels stay available. When all eight chats are busy, the next request waits for a slot.
- **Resize a busy Team room more smoothly.** Trace shows the latest 40 messages plus older active work and pending approvals. Choose **Show earlier messages** to read back through the conversation. Folded transcripts load when you open them.
- **Keep the latest message in view.** If you’re following new replies, the conversation stays at the bottom when you leave full screen, restore a maximized window or move Bots into its own window. You can still scroll up to read older messages.

1.88.0 lets a team lead review individual file requests and includes GPT-6.3 Astra in cost estimates.

- **Let the lead review file requests.** In Bots, open the lead’s **About** tab and turn on verified file requests under **In the team**. When the lead delegates a Team room job, it can approve or decline a single verified read or edit to an existing project file. Both bots need Claude Code or Codex and **Allow edits** for chats and routines. Each review uses a separate model call and counts toward the lead’s daily limit. You can answer first. Commands, merges, wider access and requests Trace can’t verify still need you.
- **See Astra costs offline.** Trace now includes standard GPT-6.3 Astra prices in the app. The daily estimate includes previously recorded Astra tokens, even before Trace downloads a price update. It shows the API equivalent of your usage. Your subscription bill may differ.

1.87.0 lets you keep a team chat beside your workspace and choose which account each channel or bot uses.

- **Pop out Bots.** Keep the Team room or a bot's chat open in a separate window while you work in your channels. Choose **Dock in Trace** or close the window to bring it back. Your draft stays in place and replies keep coming.
- **See who needs you.** A bell on Bots counts teammates with a pending decision or a problem. On your phone it counts bot chats waiting for you.
- **Answer questions in Chat.** When Claude Code, Codex or a compatible agent sends a supported question form, choose an option or type an answer. Choose **Later** to put the question back in the conversation and keep your draft. Codex can also ask while it continues working.
- **Use several accounts.** In **Settings → Accounts**, add up to ten named profiles per provider alongside your default sign-in. Choose a profile for a channel or a bot. Claude Code, Codex, Gemini CLI and enabled Hermes Agent profiles stay on this computer. Named Gemini profiles require agy 1.6.1 or later and keep their sign-in in a private local folder.
- **See reasoning effort.** The Chat header shows the effort beside the model when available, for example **GPT-6.3 Astra | High**. Claude Code terminals using Trace's status line show it too.

1.86.0 brings the phone and your other computers much closer to what the computer itself can do, and fixes several problems in chats and stopping.

**On your phone**
- **Team room.** Each team has a Team room button: read it, write to it, and stop a bot's work.
- **Choose the folder.** A new channel can start in any project or folder that computer already uses, shown with its full path, and a stopped channel's folder can be changed.
- **Channels.** Close or duplicate a channel, paste a picture into a terminal channel, and see each channel's model and folder.
- **Tasks.** Create, edit, send and remove tasks, move them to any column, and see their details, notes and pull request.
- **Bots.** Change a bot's settings and instructions, create and edit its routines, add and remove bots and teams, choose the team lead, read, approve and edit a bot's skills.
- **Project.** Read a project's changes, history and files; ship (stage, commit, push, pull request); run project checks; restore or delete a backup.
- **More.** Usage for 7, 14 and 30 days, a search box in History, and more of the everyday settings.

**From another computer**
- Its tab now has Usage, Tasks, Memory, Bots (with each bot's chat and the Team room), Project and Settings, and can add chat channels, Gemini's too.

**Chat on the phone and another computer**
- The list of slash commands, compact, Send again, earlier messages, the whole conversation, a custom agent's chat, and starting a Round Table.

**Confirming on the device you are using**
- Actions the computer used to confirm in a pop-up of its own (ship, running checks, restoring or deleting a backup, Full access) are now confirmed on the phone or computer you are using. A phone that may start and stop agents can therefore do them without anyone at the computer.
- A watch-only phone still only watches: the computer refuses everything else.
- Sign-ins and keys never leave the computer. A folder that holds them cannot be browsed from another device, and files that look like secrets are listed by name only.

**Team inbox folder**
- A team can have an inbox folder. A text file put in its `requests` folder is given to the team lead as work, and a report appears in its `reports` folder. Put the folder in a synced drive and another app, such as Claude Duet, can hand your team work and read the result. Work that arrives this way is treated as coming from outside: it runs at the lead's routines' level, and what the bots learn from it waits for your approval.

**Fixes**
- **Codex kept asking after you chose Full access.** A Codex chat switched to Full access while it was working went on asking until that reply ended. Trace now allows what Codex asks straight away.
- **Gemini could not take a message while it worked.** A message you write during a Gemini reply is now held above the box and sent when the reply ends.
- **Stopping is faster and more reliable.** Ending a program and what it started now takes milliseconds. On a very busy computer the earlier way could take many seconds and leave programs running.
- **Updates.** Trace now records when an update downloads and installs, and what asked for it.

1.85.0 lets a team start work by itself.

- **A team lead's routine goes to the team.** Give your team lead a routine on a schedule, such as "every weekday at 8:00, work through the open items". When it runs, Trace puts it in the Team room as a request. The lead hands the jobs out, checks each answer and passes on the next step, as it does when you ask yourself. Before, a routine ran only in the lead's own chat and could not use the team.
- **What stays the same.** Routines of other bots, and routines started by GitHub or a webhook, run in the bot's own chat as before. Trace has to be open for a team routine to run.

1.84.1 lets a bot you name in the Team room see the conversation, and lets a request run longer.

- **A named bot sees the room.** When you wrote to one bot with @, it got only your message, so "@Scout review" had nothing to review. Every bot now gets the recent room messages with its request, as the team lead already did. The same goes for a bot the lead gives a job to.
- **A request can go further.** One Team room request can now go eight rounds of hand-offs, not four, and hand out up to 24 jobs in all. When it reaches either limit the lead says so and you ask again to go on. Before, a busy lead could have jobs refused for handing out more than 20 in five minutes; that limit no longer applies to the lead in the Team room.
- **Recent results in full.** The two most recent bot answers are passed on at length (up to 3,000 characters each), so a bot asked about a teammate's report can read it. Before, each was cut to 400 characters.

1.84.0 fixes the team lead's hand-offs, and makes it check its team's work by itself.

- **Jobs the lead hands out no longer go missing.** When the lead wrote a job over several lines, such as a list of steps, Trace did not read it as a hand-off: nothing was sent, the room said nothing, and the lead just seemed to keep answering you. Jobs of any shape are now read and sent.
- **Several jobs at once.** The lead can give up to six bots a job in one reply, and they work at the same time. Before, it could hand out one job per reply, so you had to keep telling it to proceed.
- **The lead follows up on what it hands out.** When a bot finishes a job the team lead gave it, Trace now takes the answer back to the lead straight away. The lead checks it against what you asked, then either tells you it is done in a few sentences, or hands what is still missing, or the next step, to whichever bot fits and checks again. You no longer have to ask the lead to look. Before, the lead was never told the bot had answered.
- **It cannot run away.** A request ends after four hand-offs, as before, and the lead's check runs at its routines' permission level because it is reading another bot's words.
- **What does not change.** A bot you name yourself with @ answers you directly, with no check by the lead. Work you stop is left for you to take further.

Each job the lead hands out now uses one more turn of the lead. Up to four bots' chats run at once; further jobs wait their turn.

1.83.1 makes stopping a channel safer on Windows.

- **Trace closing by itself when you stop a channel.** Trace sometimes ended at once, with no error, as a channel was stopped. The likely cause: Windows could mistake Trace for something the channel's program had started, most often after an update, and end it along with the channel. Trace now works out for itself exactly what a channel started, and can never include itself. The same safer stop is used for checks and commands that run over their time limit.
- **If it still happens,** Trace now notes each stop before it begins, so **Settings → Running application → Application stability & crash diagnostics** shows whether it ended mid-stop.

1.83.0 adds opt-in daily Team room reviews and improves Claude usage readings.

- **Schedule a read-only review.** Mention two to six specialists and a file such as `README.md:1`, choose Schedule daily review, then check the local time and send. Trace must be open and ready at that time. Claude and Codex participants need both permission levels set to Ask. Each day the reviewers and lead receive excerpts from the current clean commit in fresh sessions. Choose only files suitable for sharing. Turn off daily review cancels the schedule and its outstanding work.
- **See available Claude limits.** If the default login has no reading, the status bar shows labelled readings from named accounts, prioritizing those in use. This does not switch accounts.

1.82.0 helps Team room reviewers share evidence and resume interrupted work.

- **Share source excerpts.** Name a file such as `src/save.ts:85` in a panel question. Trace can send the reviewers and lead the same numbered excerpts from up to three committed files. The composer previews eligible names. Add `--no-evidence` to skip sharing. Excerpts become part of the participants' chats, so leave confidential files out.
- **Approve matching Git reads together.** When several Codex reviewers in one panel ask for the same supported Git read, the desktop Team room offers a single Allow once button. You can still answer individually. Future requests still need approval.
- **Resume interrupted reviews.** With startup resume on, Trace reconnects chats first and can retry unfinished reviews or a missing summary once. It keeps accepted reports and checks the revision, team, evidence and run limits again. Stops and denials still hold the panel.

1.81.1 improves long desktop chats and fixes missing Codex approval controls.

- **Long conversations.** Trace shows the latest 80 entries by default to reduce freezes when resizing busy channels. Use Show earlier messages to read older entries without losing your place. Pending approvals stay visible.
- **Resumed Codex chats.** New requests now keep their own Allow and Deny controls when Codex restarts after going idle, even if it reuses an earlier request number.

1.81.0 adds supervised panel reviews in the Team room.

- **Ask several specialists at once.** Name two to six teammates, select Panel review and send a question. Each reviews independently at Ask. The lead gets their reports together and can flag disagreements or missing evidence.
- **Keep reviews on the same revision.** Panels require a clean tracked Git checkout. Trace checks the commit and each report's file and line. You still decide whether the evidence supports the conclusion.
- **Recover interrupted reviews.** Use the recovery command in the room to retry missing work once. Stopped reviews stay stopped. Each panel turn reserves a daily run, including retries and the lead's summary. Ordinary room messages remain exempt.

1.80.1 closes five gaps a second review found in 1.80.0's fixes.

- **Automatic pull requests: files added by a commit hook.** If a project's own commit hook adds a file to the commit that Trace did not put there, the commit stays on your computer and is not sent until the checks have run with it.
- **A task changed while Trace works on it.** If you change a task's folder, channel or files while its checks run or its changes are being sent, nothing is sent as it was, and the task says why. A pull request opened a moment before the change is named in a note and never linked to the task in its new project.
- **A bot's waiting work after a restart.** A webhook or routine that was waiting when Trace quit is not run if its bot was moved to another project in between; its history says so.
- **A bot's runs a day after updating.** A bot that had already used all its runs for the day before the update can no longer start one more.
- **Releases.** An automatic release now stops if a newer change is merged while it waits, so it can never build a commit other than the one that was tested.

1.80.0 fixes twelve problems found in a review of 1.79.0, and gives Claude Code your shared rules once.

- **Automatic pull requests send only what passed the checks.** If the checks keep changing files, if a file changes after they pass, if a pre-commit hook rewrites a file, or if the checks ran with changed files the pull request would leave out, the pull request is held and the task says why and what to do. A hook that formats files (lint-staged, Prettier) now stops the first try: the commit stays on your computer, and moving the task to Ready for review again checks it and sends it. A task limited to a subfolder now commits only that folder's changes.
- **A task runs where it was saved.** A task is not sent, and no pull request is made, while its channel works in a different repository; the message says how to fix it. A channel in a subfolder of the same repository is fine, and the task names the folder.
- **Undo and Redo do exactly what they asked about.** If any file changes while the question is open, nothing is changed and you are asked again with the new count.
- **A restore keeps the devices you removed removed.** A phone removed or made watch-only, or a computer unlinked, while a restore waits for the restart stays that way after it. "Let my other computers start Trace here" stays off if you turned it off.
- **Bots after a restart.** A bot's reply cut off by quitting Trace is continued only if it was your message. A routine is run again once, at its own level, never as a message from you; a Discord message continues at Discord's level. An event that was running is retried with what the event sent; if that was not kept, it is not run without it, and you are told.
- **Queued bot work stays in its project.** A message, picture or Team room request waiting for a bot that was moved to another project is not delivered there; you are told instead.
- **Pause stops background runs too.** Pausing a bot or a team now also stops a run the background runner started while Trace was closed. Until the runner confirms, the page, phone and Discord say it is still stopping. A background runner from an older Trace cannot do this: its run finishes within its time limit, and the page says so. Pause all works as before.
- **A bot's runs a day are counted properly.** The count no longer resets when a busy bot's history fills up, and it starts again at your local midnight. Requests you type still do not count.
- **Drafts on the phone and other computers.** Text and pictures you are writing in a chat are kept while an earlier message is still sending, and when the chat stops, starts or restarts. Only what was sent is cleared. Closing or reloading the page still loses a draft.
- **Today's Codex usage** now includes new work added to a conversation started weeks ago.
- **Claude Code reads your shared rules once.** A project's CLAUDE.md no longer gets its own copy when Claude Code already gets them through an `@AGENTS.md` line or from a CLAUDE.md in a folder above. AGENTS.md always keeps them for Codex. To take out copies already doubled, choose **Save and apply** on the Shared rules page once.
- **Releases.** An automatic release is no longer skipped because a build-only run of the same version happened first.

After updating, a bot reply that was cut off by the update itself is not continued once; ask again if you need it.

1.79.0 gives each team a Team room, and brings teams to the phone and Discord.

- **Team room.** Each project's team has one conversation where you ask the team for something. Your team lead answers, or hands the request to the right bot, and the room says who took it ("Scout handed this to Vera").
- **Name a bot** to send a message straight to it: start with its name, or press its chip under the message box. A team with no lead asks you to name a bot or choose a lead.
- **See the work as it happens.** Each bot's work shows as a card with what it is doing, then its result. **Stop** on a card stops only that request. A busy bot does your request next, and the room tells you so. If a bot's chat fails while it works, the room says so at once.
- **A job the lead hands on runs carefully.** It runs at the lowest permission level involved, and anything the bot learns from it waits for your approval. A bot you name yourself works at its own level. Requests you type do not count against a bot's runs a day.
- **A bot's own chat stays tidy.** Team room requests fold into one line there, and new results in a room are counted on its row until you look.
- **Phone.** Bots are grouped by team, as on the computer, with what each is doing and what is waiting for you. A phone that may start and stop agents can pause or resume a team, and approve or dismiss a lesson. Skills are read and saved on the computer only. A watch-only phone can read all of this but change nothing.
- **Discord.** Once your server has bots from more than one team, a new bot's channel is named with its team (`coding-hub-vera`). Existing channels keep their names unless a name becomes unclear, and a bot brought back with Undo reuses its channel. Status and paused messages say which team a bot is in.
- **Other computers.** A linked computer's tab says which bots' chats are running there and where to read them.

The Team room is on the computer only for now, not on the phone.

1.78.0 puts each bot's chat on its own page.

- **Chat with a bot on the Bots page.** Choose a bot and write to it there. You see its work, its approvals and its replies as in any chat, with one-click questions for its role. A bot's chat no longer needs a channel.
- **Trace runs the chat for you.** It starts a bot's chat when a message is for it and stops it after a few minutes idle. The conversation carries on next time, and you can read it while the chat is stopped.
- **Up to 4 bots' chats at once, on top of your 8 channels.** Bots never take a channel's place. If all four are busy, your message waits and the page says so.
- **Stop.** Stop on a bot's page stops what it is doing now, without pausing it.
- **Unread replies and approvals.** Replies you have not read are counted quietly beside the bot. An approval a bot asks for is in Needs you under its name, and its alert opens the Bots page at that bot.
- **Routines, jobs from other bots and Discord messages** reach a bot's chat without anything being open.
- **On the phone,** open a bot's chat from Bots, running or not, and answer its approvals. A watch-only phone can read it but not write.
- **Bots whose chat was a channel** keep that channel until you close it, then continue on their page with the same conversation.
- **Settings take effect at once.** Changing a bot's level, model, agent or folder applies in its chat straight away, or when its current reply ends. If an earlier conversation cannot be continued, Trace starts a new one and says so.
- **A reply that shows no sign of work for 30 minutes is stopped,** and the chat says why. A routine's turn uses its bot's own time limit.

A bot's chat on its page has no Undo last turn and no automatic project checks; a bot's chat that is still a channel keeps both. Gemini CLI bots still run routines only.

1.77.0 lets you build a team of bots, and makes Pause really stop a bot.

- **Add a team.** On the Bots page, **Add a team** starts a team for any project Trace knows: with a team lead, with nobody, or with the same roles as another team.
- **Add a bot by role.** **Add a bot** offers Team lead, Reviewer, Tester, Writer, Researcher, Builder or a blank Teammate, each with a ready-made job you can change. Or start from a copy of a bot in another team: the copy brings its job, skills, permissions and the lessons you kept, not its routines or chat. A bot's name must be unique within its team. The ready-made routines are still one click away.
- **Team lead.** Each team can have one lead, chosen under a bot's About. For now it is a label; the lead starts handing work to teammates when the Team room arrives.
- **Pause really stops a bot.** Pausing a bot now stops what it is doing and holds everything until you resume: routines, Run now, jobs from other bots, Discord messages and messages in its chat. **Pause the team**, under Team actions, does the same for every bot in a team. Pause all works as before.
- **Undo.** Removing a bot, a team or a routine, or dismissing a lesson, shows a notice with **Undo** for a few seconds (Ctrl+Z works too). A removed bot's lessons are retired, not used again.
- **Up to 50 bots** (it was 20). A Trace older than this version cannot read a bots file with more than 20 bots, so update your other computers before going past 20.
- **Bots with the same name** in different teams are told apart by their team on the phone and in Discord.
- **Tools after an update (Windows).** A channel that started in the seconds while an update was installing could come back without its Trace tools (shared memory and the channel tools) for its whole session. Channels now start those tools from Trace's own storage folder, which an update does not touch. If a channel is missing its tools after updating to this version, stop it and start it again once.

1.76.0 turns the Bots page into teams: a team of bots for each project.

- **A team for each project.** The Bots page now lists your projects down the left, each with its own team of bots and a count of what needs you. A bot joins the team of the project folder it works in; bots with a folder of their own are under **Not in a project**. Your bots, routines and settings are unchanged.
- **See what each bot is doing.** Every bot shows its state in words: Ready, Working on a routine, Waiting to start, Paused, or Needs you when it has a lesson or skill for you to review or something is wrong.
- **Details beside the list.** Choose a bot to see four sections: **About** (edit its job), **Routines** (turn each on or off, Run now, add, edit, delete), **Memory** (approve or dismiss what it wants to keep) and **Work** (what it has run). On a wide window all four show at once.
- **Team overview.** Each team has one view of what needs you, what is coming up and the latest work.
- **Everything from before is still here.** **All settings** opens the full bot editor, and New bot, Discord, Pause all, run history and secrets work as they did. A bot's chat still opens as a channel.
- **Times in your own time zone.** A routine that ran late, catching up after Trace was closed, no longer shows its time in UTC.

This is the first step of a larger change. Adding bots by role, a team lead, chat on the Bots page and a Team room come in later versions.

1.75.1 hides passwords written inside an address on the Tools page, and cleans up Undo copies when you close a channel.

- **Passwords in addresses stay hidden.** A tool server started with an address that holds a user and password, such as `postgresql://user:password@host/db`, showed them in full on the Tools page. Trace now shows `postgresql://[redacted]@host/db`, wherever the address appears. The value after short key options (`--key`, `--pat`, `--pwd`) is hidden too.
- **Closing a channel deletes its Undo copies.** Undo last turn keeps copies of your files inside the project's Git repository, up to 40 per channel. They used to stay there for good after the channel was closed. Closing a channel now deletes them. Stopping or restarting a channel keeps them, and your own commits and branches are never touched.
- **Each Claude account once on Usage.** Plan limits showed "Claude · Personal" twice when Claude Code's own sign-in and your Personal account were the same login. It now shows each login once, as the status bar already did.

1.75.0 fixes what a full audit of Trace's code found: about 130 bugs, security gaps, leftovers and out-of-date help pages, each one checked twice before it was fixed.

- **Discord bots answer every message.** A message sent from Discord to a bot whose chat was already open never got its answer posted back; only the first one did. Sending **stop** now also stops a message still on its way, a permission problem has a **Try again** button, and a Discord channel you deleted is not made again.
- **Updates from another computer.** Pressing Update for a linked computer that was already up to date left that computer unable to update until Trace was restarted. It no longer does.
- **Closing and quitting.** With "Keep running when the window is closed" off, closing the window on Windows now quits Trace properly, so your channels start again next time. Quitting twice no longer cuts a save short, and choosing Keep Trace open leaves Trace fully usable.
- **Phone.** Auto permissions can be chosen from the phone. A Round Table with five or more seats no longer keeps reconnecting. Tabs opened from an alert are no longer stuck as watch-only, panels close when you leave a channel, the microphone works again after a failed start, and a Mac with Screen Sharing off says so.
- **Safer.** Text one agent sends into another's terminal can no longer break out and be typed as keys. A custom agent's confirmation shows every argument it can run. The Tools page hides keys written inside a server's arguments. A secret address Trace gives Codex and custom agents is no longer visible to other accounts on the same computer.
- **Chat and Round Tables.** Numbered steps keep counting (1, 2, 3) across blank lines and code blocks, and file patterns like `src/**/*.ts` show as written. Agents joining a Round Table see your recent messages. The setup panel no longer closes while you select text. Alerts name the right agent.
- **Channels.** A running channel can be renamed and given budget alerts without stopping it. Start in order no longer gives up on a channel that is already running. A terminal kept running in the background shows as running again in Session history.
- **Agents.** Settings → Agents no longer says an installed agent is "Not installed" when it was only slow to answer. A custom agent that asks for you stays at Needs you until you answer. Tests and lists for a custom agent can no longer hang.
- **Bots, memory and tools.** Shared memory shows and saves to the project you chose. Bot settings keep skills you were still writing, number fields accept a retyped value, and lesson notes carry your local date. An event hook that cannot start says so instead of switching every hook off. Ship no longer shows the previous repository after a quick switch.
- **Tidier.** Unused code, styles and settings were removed, and the help pages and README now match what Trace does today.

1.74.1 names Trace in the Mac's menu bar.

- **About Trace, Hide Trace, Quit Trace.** On a Mac, Trace's menu in the menu bar said "About ai-coding-hub" and "Hide ai-coding-hub", the name of its code package. It now says Trace. Your settings stay where they are.

1.74.0 keeps Claude Code, Codex and Gemini CLI up to date by themselves.

- **Agents update themselves.** Trace checks Claude Code, Codex and Gemini CLI a few minutes after it starts and every 6 hours, and installs a new version when there is one, with no windows. It never updates an agent while one of its channels, bot runs or sign-ins is working: it waits and tries again. Starting a channel during the minute an update takes says so and asks you to start it again shortly.
- **Settings → Agents → Updates** shows each agent's version and what happened last (updated, up to date, or why it couldn't), with **Update now**. Turn off **Keep Claude Code, Codex and Gemini CLI up to date** to manage them yourself. An agent installed in a way Trace can't recognise is left alone, and the line says why.

1.73.2 names each channel after its project again.

- **Channels show their project.** A channel's header says the project it works in ("CH1 Coding-Hub") instead of its agent's name, as before 1.72. The agent still shows by its icon and coloured edge, and a channel you renamed keeps your name. Notices and the command menu still say which agent is asking ("Codex · CH2 needs approval").

1.73.1 puts each channel's header back the way it was before 1.72.

- **Channel header, as before.** The usage numbers and the model sit at the right again, with the account, ··· and the state. A wide channel no longer pulls Working (or Ready) into the middle of the header.

1.73.0 fixes what a second full design and accessibility audit found across the whole app, Help and Files included, and shows your overall Claude week again.

- **Your Claude week is right again.** Claude Code now reports its weekly limit as "Current week (all models): 23% used · day 2 of 7". Trace missed that line and showed only the Fable week. The status bar and phone show your overall week again.
- **Personal and Work in turn.** With two or more Claude accounts in use, the status bar shows each one in turn, every 6 seconds. It holds still while you point at it or it has the focus, stops while Trace is hidden, keeps an account near its cap in view, and never hides one at 75% or more.
- **Keyboard.** F6 and Shift+F6 move between the top bar, each channel, the guide and the status bar. Tab no longer gets stuck in a terminal. In a plain shell F6 goes to the program, and Ctrl+F6 leaves any terminal. Menus answer the arrow keys, Home and End, and Escape everywhere, and focus returns to what you were on after a question closes.
- **Getting started** sits beside your channels instead of over them, folds to a narrow rail when a channel needs you or the window shrinks, and stays open once you open it.
- **Help and Files.** Pages no longer get cut off at 175% and 200% on small laptops (the Help header). Help groups its topics with Start here first and works with the arrow keys. The file tree works like a real tree, long files open quickly, and Ctrl+A and Copy take the whole file.
- **Chat.** "Stopped by you." appears only for stops you made; a stop from Discord or from Trace itself says so. Question choices no longer all look picked. Screen readers hear who said each message.
- **Bots, Settings and tools.** Plainer words ("Default account (the CLI's own sign-in)"), buttons named with what they act on, Gemini CLI's install help leads to Google's real instructions, and Settings and the diff load faster. Verification profiles show commands as rows, and switching to Edit as JSON keeps your arguments exactly.
- **Phone.** Panels behave like real dialogs, text follows your phone's text size, the app starts with a third of the code (it loads the rest as you open it), and buttons and fields are easier to tap.
- **Contrast.** Higher contrast and Windows contrast themes outline what is chosen and focused across the app.

1.72.0 is a design overhaul of the whole app, from a full design review of every screen at every common screen size.

- **Honest channel states.** "Working" now means an agent is actually busy. A channel waiting for you says **Ready**; one that finished while you weren't looking says **Replied** (it replaces "Done", which clashed with the Tasks board); **Needs you** is for approvals and plans to review. The computer, your phone and linked computers always show the same state.
- **Channels have real names** ("CH2 Codex") instead of all showing the folder name, and notices say which agent needs you ("Codex · CH2 needs approval").
- **Settings fits every window.** No wasted help panel on small screens (a "Changes · Undo" chip instead), larger and fuller on very large ones, plain words with technical details one click away, and your unsaved shared rules are never lost: Trace keeps the draft and asks before you leave, close or quit.
- **Chat and Round Tables.** Every agent is listed in Show by name (the lead as "this channel"); signal words like PLAN READY become small labels; Approve plan sits under the plan (Ctrl+Enter); closing a table asks first; "Send again" after a failed reply; one Stop button.
- **Bots.** Editors open in a side panel where you are; deleting a routine asks first; shorter forms with advanced parts folded away; new bots' chats ask before editing files; "Save and run now"; clearer run results.
- **Projects and tools.** Plain Git words in Changes ("Included in the commit"), session history rows you can tell apart and filter, pages that no longer break on a laptop at 150%, and the pull request target follows your repository's main branch.
- **Phone.** **Allow and Deny buttons** for Claude Code and Codex approvals (with a check that the request is still waiting), Stop asks first, plan limits show when they reset, a two-pane layout on tablets, and settings names that match the computer.
- **Watch-only phones are watch-only.** A phone not allowed to start and stop agents can see everything but can no longer type, answer approvals or change settings; the computer enforces it.

1.71.2 makes Restart and install finish on its own on a Mac, and keeps long chats running through an update.

- **Restart and install closes Trace on a Mac.** Choosing Restart and install (or updating from your other computer) left Trace open in the menu bar, and the update installed only when you quit Trace yourself. Trace now closes, installs and opens again on the new version. This takes effect from the update after 1.71.2.
- **Long chats keep running through an update.** With Keep chats running after Trace quits too on, a busy chat could pass the 8 MB record Trace keeps to take it up again; after an update Trace then started it again on its conversation and cut off the reply it was writing. The record now holds 32 MB, enough for a busy day's chat.

1.71.1 lets you keep working on a Mac while an update gets ready to install.

- **No more waiting on a Mac update.** When an update installed on a Mac (Restart and install, or asked for from your other computer), Trace refused to start channels for a minute or more while macOS took in the update, saying it was preparing to install. macOS now takes it in first, while you keep working; Trace stops new channels only for the few seconds before it restarts. Start a channel meanwhile and the update waits: it installs the next time you quit Trace. This takes effect from the update after 1.71.1. Windows was not affected: there the wait is a few seconds, right before Trace closes.

1.71.0 redesigns Settings → Tools, counts every computer in Today and the budget, and makes Trace easier to use with a keyboard or screen reader.

- **Settings → Tools, redesigned.** One grid lists every MCP server and plugin, with a column for each agent (Claude Code, Codex, Gemini CLI) showing whether it loads it. **Check** asks Claude Code and Codex whether each server actually connects or needs a sign-in. Gemini CLI's servers and plugins are listed and can be switched on and off. **Add** checks the name and what you paste before writing anything, and adds to your own settings, not the project's shared file.
- **Extend Trace.** Trace plugins, VS Code and event hooks move to their own section, **Settings → Extend Trace**.
- **Today counts every computer.** The status bar's Today total and the phone add in your other computers' usage for the day (from sync); the tooltip lists each one. The daily budget warning and the budget alert use the same total, so they agree.
- **Updating another computer finishes on its own.** An update started from another computer or the phone now installs silently on Windows and starts Trace again, instead of stopping at the installer's Finish button.
- **Screen readers.** Terminal channels can be read by a screen reader: on by itself when the computer reports one, or with **Settings → Appearance and keyboard → Screen reader support in terminals**. A chat reply that's still coming in isn't read out again at every word. Channels and Settings have headings to jump between.
- **Keyboard.** Move a channel earlier or later from its menu, or with **Alt+Shift+Left/Right**, as well as by dragging. **F6** in a terminal or chat moves to that channel's buttons (Tab in a terminal still goes to the CLI). Focus is easier to see in fields and the command menu.
- **Contrast.** Higher contrast now follows your computer's contrast setting until you choose it yourself, and makes more dividers visible. In Windows high-contrast mode, channels' status edges and the usage meters are drawn again. The phone follows the phone's contrast setting.
- **Copy on the Mac, paste on the PC.** While you view or control your Mac's screen from another computer, text you copy on the Mac now reaches that computer's clipboard within about a second. Before, it stayed on the Mac (macOS Screen Sharing sends it only to Apple's own app). Update Trace on both computers. Only text copied while the screen is open comes over.
- **Window size.** Trace opens at a size that fits the screen it's on, and its smallest size fits a 1280×720 screen at 150%.
- **Phone.** Its panels take focus and close with Escape; the terminal and chat load only when you open one, so the app starts faster. Round Table menus and the remove-image button are easier to tap.
- **Fixes.** The Changes page's Ship steps are circles again (they were stretched into ovals). Resizing a terminal is smoother. Interface scale no longer cuts off panels sized to the window. Trace does less work in the background while you're not looking at it.

1.70.3 makes removing an added agent easy to find.

- **Remove agent, labelled.** Every added agent (such as Hermes) now has a **Remove agent** button at the top of its page and on its card in **Settings → Agents**, with a question before it removes anything. Before, the only way was a small unlabelled trash icon at the bottom of the agent's page. Claude Code, Codex and Gemini can't be removed (turn them off instead). A chat of a removed agent finishes what it's doing, then can't start again, and says why.
- A long agent name no longer pushes its status badge out of its card.

1.70.2 applies your shared rules by itself when a channel starts, and keeps the Hermes usage meter steady.

- **Shared rules apply themselves.** Starting a channel in a folder that doesn't have your current shared rules no longer stops at **Apply shared rules**: Trace writes them into that folder's `CLAUDE.md` and `AGENTS.md` (the same safe way Apply does), starts the channel, and tells you it did. A folder that already has them is left untouched, so worktrees don't show changes. Turn it off in **Settings → Memory and rules → Apply shared rules automatically when a channel starts**. Trace still asks instead when it can't write safely (a linked file, a broken rules section, an unreadable file).
- **Rules from your other computers wait for you once.** Rules changed on another computer arrive with a notice and wait until you choose **Use the new rules** on this computer; then they apply automatically as usual. Until then, channels in projects without them don't start (bots and schedules included). Rules you change on this computer apply right away.
- **The Hermes meter stays put.** When Hermes can't be checked (no Hermes chat open), the status bar keeps its last numbers, dimmed, with "as of" the time they were read, for up to a day; it checks again as soon as a Hermes chat starts. Switching Hermes off removes its meter at once, and a cancelled or signed-out Nous Portal plan clears it.

1.70.1 fixes Claude chats that kept saying "working" after Claude had finished.

- **No more stuck "working".** A message you sent while Claude was busy could be taken into its reply without Claude saying so, and Trace then waited for it for good: every later reply finished, but the chat stayed on "working" and blocked adding agents. Trace now notices the message was taken in, and if Claude goes quiet after a reply with nothing left to do, the chat stops "working" after 15 seconds.
- **Stop always works.** Stop now ends the reply even when Claude has nothing running (within 3 seconds), or when a turn has gone silent (within 10 seconds). A message you sent before pressing Stop is still answered.
- **A failed reply stays failed.** A reply that ended in an error is no longer reported as a success to a Round Table or a bot because a background task reported back in between, and an old error no longer carries over to a later reply.

1.70.0 lets you talk to your bots from Discord, and answer their approvals there with Yes and No buttons.

- **Talk to a bot in its channel.** A message you post in a Claude Code bot's Discord channel goes to that bot's chat, and its reply is posted back (with "typing…" while it works). Pictures you send go along too. Turn this on or off per bot with **Talk to this bot from Discord**. Codex and added agents such as Hermes can't be made to reliably ask first, so they explain that and don't take messages from Discord.
- **Quick commands.** `run <routine>`, `pause`, `resume`, `resume all`, `stop` (pauses every bot and stops what they're doing, at once), `status` and `help`, handled by Trace itself.
- **Approvals as buttons.** When a bot needs permission, Discord shows the exact command with **Yes**, **No** and, where it applies, **Yes, and allow edits for this chat**. Only the bot's owners can answer; no answer within the wait (15 minutes by default, 5–60) counts as No; answering in Trace updates the message; and every Discord approval also shows a notice in Trace.
- **Kept safe from Discord.** A bot asked from Discord can at most edit files and asks before running commands, never Full access (a routine set to Full access can't be run from Discord). Claude's own file operations inside the project and read-only commands count as allowed; your own Claude Code allow rules still apply. Your own Trace chats' approvals never go to Discord.
- **Messages while Trace was away** are answered when it's back (the newest 20), marked as such; a `run` or `stop` older than 10 minutes isn't carried out.
- **Note:** with **Talk to this bot from Discord** on, routines in that bot's chat now ask before `npm test`, builds and similar commands, and an unanswered request counts as No. Turning **Post to Discord** or **Talk** on or off restarts the bot's chat.

1.69.0 connects your bots to Discord: each bot gets a private channel in your own Discord server, where it posts its alerts and, if you like, its answers.

- **Connect Discord.** **Settings → Discord** (or **Connect Discord** on the Bots page) walks you through it: make a private server, create an app named Trace on Discord's developer site, copy its token (with Message Content Intent on and Public Bot off), paste it into Trace, open the invite link Trace makes, and type the 6-digit code Trace shows in your server so it knows the account is yours. You can add up to 3 owners.
- **Your token stays safe.** Trace checks it with Discord, then keeps it encrypted on this computer. It's never shown again, synced, backed up or written to any log; you can **Replace token** or **Disconnect** at any time. Trace only works in your one server and leaves any other it's added to.
- **A private channel per bot.** Turn on **Post to Discord** in a bot's settings and it gets its own channel under a "Trace" category, visible only to you (the owners) and the bot. Renaming the bot renames its channel.
- **Alerts and answers in Discord.** A bot posts what its routines would tell you (following each routine's **Tell me**), and if you choose, each run's whole answer and the jobs other bots hand it. Nobody is ever pinged, links show no preview, keys are hidden, and during quiet hours posts arrive silently. Long answers are split neatly or attached as a file. Note that what bots post is sent to and stored by Discord.
- **Talking to your bots from Discord**, with Yes/No buttons for approvals, comes in a later release.

1.68.0 brings a tidier top bar, command suggestions in chat, and bots that hand work to each other or send results to a web address.

- **A tidier top bar.** The tabs are now Workspace · Changes · **Files** · Tasks · Bots, then **Activity** (Usage and Session history; this was Insight). The Projects page opens from the project menu's **Manage projects**. Search is the one box at the top right: type and pick **Search files and context for …** (or press Ctrl+Shift+F). Your other computers sit on the right as small buttons with a dot for connected or away, and the four layout buttons are one **Layout** menu. On a small screen, Files, Tasks, Bots and Activity fold into **More**.
- **Commands in chat.** Type `/` at the start of a chat message to see the commands the agent offers (built-in ones, your skills, plugins and MCP prompts), each with what it does and where it comes from. Arrow keys and Enter or Tab pick one; nothing is sent until you press Enter. `/clear` (or `/new`) starts the chat afresh on a new conversation. Commands that only work in a terminal are shown greyed with what to do instead. Codex chats get `/compact` and `/clear`.
- **Bots hand work to each other.** A bot can pass a job to another bot. In a bot's settings, **Jobs from other bots** chooses which bots may send it work and what it should do with a job. A job runs at the receiving bot's own level and budget, is treated as a request (never as your instructions), and isn't accepted from a run that read outside text unless you turn that on. Chains stop after 4 steps, loops are refused, and **Pause all** stops them.
- **Send results to a web address.** A routine (or a whole bot) can also send its results to an address you set, such as Slack, Discord, Zapier or your own server, signed with a secret you copy once so your server can check it came from your Trace. Only https addresses (or this computer and your own Tailscale devices) are allowed, and an address on your home network needs a tick first. **Send a test** checks it. Slack and Discord get messages in the form they expect.
- **Secrets are encrypted.** Saved web addresses and the secrets for incoming web requests are now stored encrypted by Windows or the Mac keychain, and addresses are shown masked. Existing ones are converted the first time this version starts. (If you ever go back to an earlier Trace, its incoming web requests stop working until you make a new secret there.)

1.67.0 lets your bots reach you when something needs you, keeps each bot to what you give it, and shows everything your agents can use.

- **Bots tell you what matters.** A routine run that finds something needing your attention ends with a one-line note, and you get an alert on your paired phone and on this computer; tapping it on the phone opens that bot. A run that fails, hits a limit, is held, is blocked, or had an approval declined always tells you, and a bot's own note can't hide that.
- **Tell me, per routine.** Each routine has **Tell me**: **Important things** (the default), **Every run** (each run's summary; the Daily standup template starts on this), or **Never**.
- **Quiet hours.** Under **Settings → Alerts and budget**: during them nothing pings you; alerts wait and arrive as one "While you were away" message when they end (on the computer if no phone takes it).
- **Not too many.** The same alert isn't repeated within a day (failures are always told), and at most 6 an hour come from one bot and 20 an hour in all.
- **Outside text stays harmless.** An alert from a routine that read a GitHub event or a web request is marked as such, its links are made plain text, and any keys are hidden.
- **Bots use only what you give them.** A Claude Code or Codex bot now runs with just its own skills and apps (plus Trace's shared memory): not your Claude.ai connectors such as Gmail or Drive, not your synced or installed plugins, and not the skills and MCP servers set up on this computer. Turn on **Use my Claude.ai connectors and plugins too** in a bot's settings for one that needs them. **This applies to your existing bots too**: if one relied on a connector or plugin, turn its switch on or give it that tool as one of its own apps or skills. Side questions in a bot's chat follow the same rule, and if Trace can't fully limit a bot it refuses to run it and says why.
- **Work or personal: an account per bot.** Claude Code bots have an **Account** choice (Default, Work…), used by every run of the bot. Changing it, or the switch above, restarts the bot's chat.
- **See everything your agents can use.** **Settings → Tools** now lists every server, skill and plugin Claude Code and Codex can reach, grouped by where it comes from (added in Trace, this project, this computer, installed plugins, your Claude.ai account, Codex), each labelled, with counts and search. The bot's **Choose a skill** and **Choose an app** lists use the same groups.

1.66.0 makes a new bot do something useful from the start: ready-made bots, a first run you can watch, and real choices for its model, skills and apps.

- **Ready-made bots.** **New bot** opens a short guide with six to start from: **PR reviewer** (reviews each pull request as it opens or changes), **Daily standup** (a weekday morning summary of what happened and what needs you), **Issue triager** (sorts each new issue and suggests labels and a reply), **Failing checks explainer** (explains a failed check and offers a fix, asking before it changes anything), **Weekly dependency check**, and **Assistant** (a helper to chat with). Pick one, choose the project, check the details, and press **Create and try it**: the bot runs once straight away and shows you what it does. **Start from scratch** is still there.
- **Template routines read and report.** A routine made from a template may run a short, fixed list of read-only commands on its own (such as viewing a pull request or listing issues); anything else is declined, since nobody is there to ask. Editing its instruction removes the list, and the editor says so.
- **Choose a model.** A bot's model is now a list of the models its agent offers (Claude Code, Codex, Gemini CLI, or an added agent such as Hermes), with "The agent's default" first and **Another model…** to type one. If the list can't be read, it says why.
- **Choose skills and apps.** **Choose a skill** lists the skills already on this computer and in the project, and copies one in. **Choose an app** lists the servers Claude Code and Codex know; a bot can use online (https) ones, and each one it can't use says why. Keys are never copied into a bot's settings.

1.65.0 brings a new Settings: Agent setup and Settings are one place, every change saves at once, and it fits every screen.

- **One Settings.** Agent setup and Settings are now one area, opened from **Settings** in the top bar, with one list on the left in three groups: your agents (Agents, Accounts, Memory and rules, Tools, Tasks and checks), Trace (Phone and computers, Alerts and budget, Appearance and keyboard, Starting and quitting) and this computer (Updates and support, Backup and data). **Find a setting** searches all of it, narrows the list and marks what matches. Links from elsewhere in Trace still land in the right place.
- **Your agents in one place.** Agents opens on a card for each agent (Claude Code, Codex, Gemini CLI, and ones you added such as Hermes) with its switch, sign-in, running channels, plan limits and version. Each card leads to that agent's own page: its account, today's use, its profiles and what it may do. The two separate "Agents" pages are gone; adding an agent is in the same section.
- **Every change saves at once.** There's no Save button any more: each setting says **Saved** beside itself, and the panel at the side lists what you changed while Settings was open, with **Undo**. A setting that needs Trace to restart says so until you do. Switches are now sliding switches.
- **Fits every screen.** A readable column with labels beside their switches; wide screens use two or three columns and a help panel that explains the setting you point at; small screens fold the list into a menu.
- **Fixed: a full shared-memory project** (5,000 notes) can always be tidied: resolving open items frees room, and the Memory page and agents can still see and resolve its open items.
- **Prices:** GPT-5.6 Sol is now $5 / $30 per million input / output tokens (its offer price ended 30 November).

1.64.0 lets your linked computers start, restart and update Trace on each other, and Mac updates now keep your channels running.

- **Start, restart and update Trace on another computer.** On a linked computer's tab, **Start** opens Trace there even when it's closed, **Restart** quits and reopens it, and **Update** installs the latest version. It works both ways between Windows and a Mac. Start works through a small service that runs from sign-in (on Windows, the screen service; on a Mac, new in this release, so the Mac needs to run 1.64.0 once with a computer linked). Only your linked computers can do this; phones can't. Channels kept running in the background keep running through a restart or update, and Trace comes back the way it was, hidden in the tray if its window wasn't showing.
- **A notice on the computer that was restarted.** When Trace comes back, it says "Restarted from <computer>", "Updated to <version> from <computer>" or "Started from <computer>", and says so if an update didn't install.
- **Mac updates keep your channels running.** On a Mac, kept channels no longer hold back an update: it installs, Trace reopens, and the channels carry on, as on Windows. (A copy of Trace run straight from Downloads instead of Applications still asks first.)
- **Quitting with an update downloaded, on Windows with a computer linked,** installs it and brings Trace back quietly in the tray (or minimized, without a tray icon), without starting your channels again; the window says so when you open it.
- **Fixed: Mac install script.** On a Mac without the Developer ID signature, an update gave up after 90 seconds while channels or bot routines ran, because it mistook the background runner for Trace; and a failed update could stop kept channels. It now waits for Trace alone.
- **Fixed: an update asked for from another computer** could be remembered and install days later; and the asking computer's tab now follows the update through to the restart.

1.63.1 fixes problems found in an outside audit of Trace: approvals, bot routines' permissions, Undo, the phone, and several smaller ones.

- **Fixed: a message could approve a prompt nobody approved.** A task, review comment or handoff request that arrived while an agent waited for your approval was typed into the prompt, and its Enter picked the highlighted option. Trace now holds it until the prompt is answered. A key pressed on your phone (an arrow, Tab) no longer counts as answering, and Trace sends held messages once it sees the agent's input box again after you answer or decline.
- **Fixed: bot routines kept within their permission level.** A routine's level now covers every seat at a Round Table and every turn of its task, until the table finishes it or you close the table; a second routine can only lower it. It no longer outlives a routine that was stopped, so your own next message runs at your level.
- **Fixed: Undo could replace another channel's newer work.** Undo and Redo now check your files again just before writing, and refuse, changing nothing, when a file they would restore was saved meanwhile.
- **Fixed: a computer link code scanned on a phone** gave the phone a computer's full access. It's now refused, with how to pair a phone instead.
- **Safer Allow edits for Claude.** `git log`, `git diff` and `git show` are no longer on Trace's list of commands Claude runs without asking, because an option of theirs can write a file.
- **A phone that can't start agents** can no longer leave handoffs for them.
- **Round Tables:** a table with a message whose images were too large to keep no longer gets stuck after a restart (Trace says to send the images again). `@Reviewer 2,` reaches that seat, as the window numbers it.
- **Chats:** a message the agent refused leaves the thread, so sending it again shows it once, and a Stop that fails says so. A chat whose agent never answers a setup step stops after 20 seconds with the reason, instead of waiting forever.
- **Plugins and event hooks** that start other programs are stopped together with them at their time limit, instead of hanging.
- **Usage and memory:** a Codex run whose log Trace couldn't tell apart shows as incomplete instead of missing; per-day usage tries again when Claude's folders couldn't be read; a memory project past its note limit stays listed and says how to bring it back; and making room for a note no longer archives handoffs when the note is refused anyway.
- **Fixed: two messages showed "Traceâ€™s"** instead of an apostrophe.

1.63.0 lets bots learn from their runs, lets you write to Hermes while it works, and makes the project menu show only what you're working in.

- **Bots learn from their runs.** At the end of each routine run, a bot notes up to three short lessons from what happened, kept in its memory. Lessons from a run that read outside text (a GitHub event, a web request) wait for you to approve them. Every lesson is checked for instructions planted to steer the bot and for secrets first: a suspicious one is dropped, and keys and passwords are masked. A bot's **Settings** list **What it learned**, with **Undo** for anything in effect. After three clean runs of a routine, the bot offers to save how it does it as a skill, which you review and edit before it's saved. A switch per bot turns learning off. On your phone you can read the list; approving and undoing are on the computer.
- **Write to Hermes while it works.** In a Hermes chat, **Send** stays on during a reply, and your message joins the reply Hermes is working on, as with Claude and Codex. A message with pictures, or one starting with `/`, goes as soon as the reply ends.
- **Hermes models in more places.** A Hermes terminal channel's settings now have a model picker (blank keeps Hermes' own default), and a Hermes seat in Round Table setup lists Hermes' models.
- **A note when @names won't work.** Starting a line with `@Hermes`, `@Codex` or another agent's name in a terminal channel now shows a note: @names bring agents in only in chat channels. What you typed still goes to the agent.
- **The project menu lists only projects with open channels.** Your recent projects, and projects on your other computers to clone, are on **Projects**, which **Manage projects** opens.
- **Adding a project no longer switches to it.** **Add project** on the Projects page adds it to your list and leaves the open project as it is; **Open** on its card switches. With **All projects** on, picking a project keeps All projects on and only changes where new channels start, and the status bar says **New channels: <project>**.
- **Fixed: answers to Claude's questions from your phone.** The options you picked on one screen now show on every screen: the computer, the phone and a linked computer.
- **Fixed: side questions in a Hermes chat.** Asked while Hermes was replying, a side question failed with "Internal error", shown twice. Hermes copies a conversation only between replies, so the side question now waits for the reply to end, and an error is shown once.

1.62.0 brings Bots, a new look, and fuller Hermes support.

- **Bots.** A new **Bots** page between Tasks and Projects. A bot has a name and picture, an agent and model (Claude Code, Codex, Gemini CLI, or a custom agent such as any Hermes model), a folder, its own instructions, facts about you, skills and tools, and its memories in shared memory. Each bot has a permanent chat that opens as a channel. Bots run **routines**: an instruction on a schedule in your time zone, when something happens on GitHub (a pull request opened or updated, checks failing, an issue or comment), or when a signed web request arrives from this computer or, with Phone access on, your Tailscale devices. A routine runs in the bot's chat, as a separate run, or as a task with its own channel. Routines never get more permission than you set for them, ask before acting unless you allow more, never type over you, run one at a time per bot, and keep to a daily limit. Every run is logged, and **Pause all** stops everything. With **Keep channels running after Trace quits** on, Claude Code and Codex routines keep running while Trace is closed; a routine missed while the computer was off runs once when it's back. On your phone, under **More → Bots**, see your bots, run a routine now, pause them and read their chats.
- **Scheduled jobs are now bot routines.** On first start, each scheduled job moves into a bot named after its project folder, with its schedule, paused state and last run. Trace keeps a backup of the old jobs first, and nothing runs twice. The Scheduled jobs page is gone; routines can run as tasks, exactly as jobs did.
- **A new look.** Trace keeps its navy but is calmer and flatter: no gradients and fewer boxes, each channel's state shown as a coloured left edge with one word, underlined tabs, and new fonts built into the app (Instrument Sans, and IBM Plex Mono in terminals and code). Context and plan limits are now **level meters** that turn orange from 75% and red from 90%, in each channel's footer, the status bar and Usage. Claude Code's context stays a token count, since Claude doesn't report its window. Higher contrast still draws frames for anyone who needs them. Your phone matches.
- **Hermes, more completely.** Your Nous plan's day, week and month limits show as meters. Turns your subscription already pays for (including your Claude plan through Hermes) aren't counted as spending. Trace shows which model actually answered a turn, and says when Hermes fell back to another. Hermes' helper agents show as steps in the chat. Suggested replies with Hermes are about ten times faster and can be stopped properly.
- **Fixed: Hermes token counts.** In 1.61.0, a Hermes chat counted its earlier turns again from the second turn on, so its usage was too high. Each turn now counts only its own tokens.
- **Fixed: saving a custom agent.** An agent whose settings left out one permission level (often one drafted for you or pasted in) wouldn't save ("permissions.edits: Invalid input"). A level left out now simply has no extra arguments.

1.61.0 adds Hermes Agent, lets you switch off engines you don't use, and shows screenshots sent from your phone in the chat.

- **Hermes Agent.** Hermes (by Nous Research) runs Claude, GPT, Gemini and many other models under one plan. Add it in one click under **Agents → Add an agent → Ready-made**. It works as a terminal or a chat channel and at a Round Table, with a model picker listing every model your Hermes plan offers. Its usage is counted like Claude's and Codex's: in Sessions, Today, the daily chart and the engine split, priced by each model's own rate, and synced to your other computers. Use outside Trace counts too. Suggested replies, side questions, the context meter, the handoff near the limit, Session history and resume all work with Hermes. Accounts & connections shows whether Hermes is signed in and warns when its setup has a problem.
- **Call a Hermes model into a chat.** Start a message with `@Hermes-Opus-5.5` (or any model your plan offers) and Hermes joins the chat on that model. A list of your models appears as you type `@Hermes-`. Name several, like `@Hermes-Opus-5.5 @Hermes-GPT-5.5`, to get answers from different models side by side.
- **What Hermes can't do here.** Hermes runs commands it considers safe without asking, and its terminal never asks before editing files, so use Hermes as a chat when you want approvals. Its chats start again on their conversation when Trace reopens, rather than running on while Trace is closed. It doesn't show what its helper agents are doing. Plan-limit meters appear only for providers that report them; Nous Portal doesn't, so ask Hermes `/usage` in a chat for its credits.
- **Stopping Hermes stops its work.** Hermes runs each turn in a background process of its own. Stopping or closing a Hermes channel, or quitting Trace, now stops that turn too, and after a crash Trace stops any turn it left running the next time it opens.
- **Switch off engines you don't use.** Under **Settings → Agents**, turn off **Use Codex** or **Use Gemini CLI** (or Claude Code). An engine that's off disappears from New channel, Round Table seats, Accounts and the status bar's plan limits, and Trace stops checking it. Channels already open keep working until you close them, and your past usage and conversations stay.
- **Screenshots from your phone show in the chat.** Images sent from your phone or another computer now appear as small previews in the chat history everywhere, including after the phone reloads, and in conversations you reopen. Before, Claude received them but the chat showed only your text.
- **Scrolling up during a reply stays put.** A small scroll up while Claude was writing could pull you back to the bottom. Now any scroll up stops following until you scroll back down or press **Latest**.

1.60.0 brings a real Projects page, suggested replies, chats that keep running when Trace closes, a view of what Claude's subagents are doing, and more accurate usage counts.

- **Projects page.** Projects now lists your projects, one card each. Every card shows its Git branch and changed files, the channels running there, open tasks and tasks ready for review, this week's usage, when you last opened it, and its worktrees. Projects from your other computers have a **Clone here** button. Each card can open the project, start a new channel there, show the folder, be removed from the list (your files stay; **Show hidden projects** brings it back), clean up its finished worktrees, and hold the project's settings. Search appears once you have more than five projects. Opening, creating and cloning a project are under **Add project**.
- **Suggested replies.** After a reply, a "Suggested" chip above the message box offers a likely next message. Press Tab or click it to put it in the box to edit; it's never sent by itself. Claude chats get Claude Code's own suggestions. Codex and Gemini chats can get them too, under **Settings → Agents**; that's off by default, because it costs a little usage per reply. Suggestion runs see only your last message and the end of the reply, never your project, and can't change anything.
- **Chats keep running when Trace closes.** Turn on **Settings → Preferences → Keep chats running after Trace quits too**, and Claude and Codex chats carry on in the background through a quit, a crash or a Windows update. When Trace opens again it picks each one back up: the conversation, a reply still being written, and an approval still waiting. Gemini and custom-agent chats still start again on their conversation, as before. On a Mac, an update still stops them; that's fixed in the next release.
- **See what subagents are doing.** In a Claude chat, each subagent Claude starts shows under its card, with a live line such as "Reading src/app.ts". Open it to see every step it took.
- **Side questions in Codex chats.** The **?** button and `/btw` now work in Codex chats too, read-only, as in Claude chats.
- **Your typing stays intact.** What Trace sends into a terminal channel by itself (tasks, scheduled jobs, the automatic handoff, review comments) now waits while you have a half-typed line, as agents' messages already did.
- **Check failures go to the right agent.** When two agents share a folder, a failed automatic check goes only to the agent whose turn changed the files. If no agent's turn changed them, it's shown on the tile for you, and no agent is asked to fix it.
- **Setup steps for new worktrees.** Under **Create isolated worktree** in a channel's settings, or on a project's card, you can have Trace copy files from your main folder (a `.env`, say) and run one command in every new worktree. Trace asks you to confirm the command. If a step fails, the agent still starts and is told what didn't finish. Files Trace copied, left unchanged, don't stop automatic clean-up.
- **Phone settings.** **Watch each task's pull request** and **Clean up finished work by itself** are now in the phone's Settings.
- **Pages fit your screen.** On large screens, pages such as Accounts, Agents and Memory use the space and sit centred, and chats sit in one centred column. On smaller or highly scaled screens, a grid of 4 or 8 channels always fits without scrolling.
- **Zoom keys.** Ctrl+= and Ctrl+- (Cmd on a Mac) now change **Settings → Interface scale**, and Ctrl+0 resets it, so the size you pick is shown and kept. Before, they zoomed Trace without Settings knowing, and the zoom stuck after a restart.
- **Laptop font.** The smaller terminal font now applies only on a laptop's own screen, not on a desktop monitor with display scaling.
- **Playful working words.** A chat's working line shows a word such as "Razzle-dazzling…" or "Pondering…", picked again for each reply.
- **Profiles on one account.** Accounts & connections tells you when two Claude profiles are signed in to the same account, since they then share its limits, and how to fix it.
- **Updates install the newest version.** A Trace left open for days used to install the first update it had downloaded, even after newer ones came out. It now keeps checking, and Restart to install checks once more first.
- **More accurate usage.**
  - Codex days that showed 0 now count: Trace reads Codex's compressed records.
  - Gemini's helper agents count toward their chat.
  - Suggestions count in the daily totals.
  - The Model column shows the conversation's own model, not a subagent's, so costs on your other computers are right.
  - Custom agents' sessions appear in Sessions, with their tokens when the agent reports them.
  - The Usage page now says plainly what each engine counts and what it can't. Claude's `/compact` summaries and its suggested replies leave no usage record to read.

1.59.2 is a bug-fix release from a full review of Trace. The one change you'll notice: linking another computer now always needs a code.

- **Linking another computer needs a code.** Before, two computers signed in to the same Google Drive could link by themselves. Now you always enter the code the other computer shows. Removing a phone also withdraws every key made from it, including on your linked computers, and a computer that's off when you unlink it is told the next time it starts.
- **Undo and Redo are safer.** **Undo last turn** goes back to just before the turn, not to the end of the turn before it, so changes you made yourself in between stay. Redo won't overwrite a file you changed after the undo. Undo and Redo never delete ignored files, such as `.env` or installed packages, when a file and a folder swap places. An Undo that's refused leaves nothing behind for Redo.
- **Task pull requests send only the task's work.** A task's commit holds only that task's files, and new files that look like secrets (`.env`, keys) are left out even when an agent had already staged them. Later changes go to the pull request's own branch, never a new one. The pull request watch tells a channel about failed checks once per commit, after all the checks have finished.
- **Quitting behaves.** **Try stopping again**, **Keep Trace open** and closing the window during the clean-up no longer lose channels or end Trace early. If you choose Keep Trace open, the channels kept running in the background come back to their tiles.
- **Backups and updates wait for work in progress.** A backup or an update restart now waits until settings, memory, tasks, agents' task tools, plugins and scheduled jobs have finished writing, so nothing is half-saved.
- **Round Table.** Stop and the working line show as soon as an `@name` turn starts. An agent called in with `@` gets the lead's summary even when you press Stop right after it, and a failed summary is never passed on as one. The other seats' catch-up notes survive a restart. Changing Rounds or seats mid-turn no longer revives a finished turn or loses a seat.
- **Chats.** A refused message no longer ends the reply under way. Gemini and custom agent chats take one message at a time and say so. Drafts of a new task, a handoff and your answers to questions stay when you switch pages.
- **Phone and linked computers.** Stop, answers and approvals always get through, even while messages are still being sent. What a phone may do is checked again at every connection.
- **Background channels.** Channels kept running through a restart redraw correctly, report it when they ended while Trace was closed, and no longer hang Trace if the background helper stops answering.
- **Screen sharing as administrator.** The older administrator part from before 1.46 is removed, because it ran from files your account can change. If you used **Also control apps running as administrator**, turn it on again and choose Yes when Windows asks.
- **Smaller fixes.**
  - Plan-limit warnings come once per account, not once per sign-in.
  - Gemini CLI usage syncs to your other computers.
  - Settings saved in one window no longer undo a change made in another.
  - Deleting your only template, or all of them, now sticks on your other computers.
  - Resolving a conflict in a shared memory note settles it on every computer.
  - Scheduled jobs that couldn't start are recorded instead of disappearing.
  - A worktree is never removed while a channel or its setup is starting in it.

1.59.1 lets you talk to one agent at a Round Table, and call another agent into a chat with @.

- **@name a seat.** Start a Round Table message with an agent's name, like `@Codex is this safe?`, and only that agent gets it and answers. The others aren't asked and there's no discussion round. You can name more than one (`@Claude @Gemini compare these`). `@Claude` reaches every Claude seat; a seat you've named, like `@Reviewer`, is reached by its own name. The other agents still see what you asked and what was answered, at the start of their next message, so they don't lose track. A name no seat has is refused, with the seats' names, instead of going to everyone. Without an `@` at the start, a message goes to everyone as before. This works on the phone too.
- **Call an agent in with @.** In a Claude chat, start a message with `@Codex` (or `@Gemini`, or an agent you've added) and Trace brings that agent into the chat: the chat becomes a Round Table, Claude writes the newcomer a short summary of the conversation so far, and the newcomer answers your message with that summary and the latest messages in view. Claude stays the one that edits files. At a Round Table, `@` an agent that isn't seated yet and it takes a new seat the same way. Wait for a reply under way to finish first: Trace says so if one is. On this computer for now; on the phone, an `@name` for an agent that isn't there isn't added.

1.59.0 brings ideas from T3 Code and herdr, two other open-source apps for running coding agents: side questions, pull requests watched for you, worktrees set up and cleaned up by themselves, and messages that wait while you type.

- **Agents' messages wait while you type.** When an agent sends a message to a terminal channel where you have half-typed a line, it now waits instead of being mixed into your line. It goes in once you press Enter or clear the line, or a minute after your last key. In Claude Code and Codex, Ctrl+C also clears the line; Gemini CLI keeps the line on Ctrl+C, so there it waits for Enter or the minute.
- **Talk to Codex while it works.** In a Codex chat, Send now stays on during a reply. Your message joins the reply under way, as it already did with Claude.
- **Side questions.** In a Claude chat, press the **?** button beside the message box, or type `/btw` and your question, to ask something without adding to the main conversation. The side question starts from a copy of the conversation and can only look, never change files. **Add to chat** sends its answer into the main chat as your message. Side questions aren't offered for Codex yet.
- **Pull requests watched for you.** After Trace opens a pull request for a finished task, it checks it every 2 minutes. When its checks fail, the task's channel is told which ones, with a few lines of the failure, and asked to fix them. When the checks pass, a review arrives, or the pull request is merged or closed, you get a notice. Each thing is said once. Turn it off under Settings → Agents → **Watch each task's pull request**.
- **Finished work tidied up.** When a task's pull request is merged, the task moves to Done by itself. Its worktree is removed when nothing in it would be lost: no changes, no commits missing from GitHub, and nothing extra apart from installed packages. Otherwise it's kept, and the task says why. Turn it off under Settings → Agents → **Clean up finished work by itself**.
- **New worktrees are ready to build.** When Trace starts a task in a new worktree, it first installs the project's packages from its lockfile (npm, pnpm, yarn or bun), so the agent's first build or test doesn't fail. If that fails, the agent still starts and is told why. Installing runs the project's own install scripts. Turn it off under Settings → Agents → **Set up new worktrees before their agent starts**.
- **Seen on one screen, seen everywhere.** A channel marked Done that you look at on your phone, or on another computer's tab, is no longer marked Done on this computer, and the other way round.
- **Layout backups.** Trace keeps copies of your channel layout, at most one every 15 minutes, the last 48. If the saved layout can ever not be read, Trace offers the newest copy that reads. It asks first, and only while no channel runs.
- **Quote part of a reply.** Select words in an agent's reply and press **Quote** (or Alt+Q) to put them in your message as a quote, ready for your comment. This works on the phone too.
- **Claude Code's background sessions keep working after Trace restarts.** A channel that kept running through a Trace restart or update lost a file Trace had made for it, so Claude Code's new background sessions (`claude agents`) started from it failed at once with "MCP config file not found". Trace now keeps the files of channels that are still running.
- **Fewer "busy" notices.** When Claude's service is busy, a chat now says it is retrying once per reply instead of once per attempt.

1.58.2 tidies the recent projects list.

- **Deleted projects leave the list.** A project folder you deleted or moved stayed in the project menu's recent projects, and choosing it failed. Trace now drops it by itself, when it opens and within two minutes after. A project on a drive that is unplugged, or a network share that is away, stays in the list.

1.58.1 fixes the idle compact offer, and a set of smaller bugs in chats, usage and linked computers.

- **Compact is offered only when a chat really was idle.** A long Claude chat offered **Compact** ("idle for over an hour") after nearly every reply once it had been open an hour: it counted from when the chat started, not from Claude's last reply. It now counts from the last reply, and **Keep** stays kept when you maximize the tile or open another page.
- **Coming back to a long chat.** A chat that continues its conversation after Trace restarts now knows the conversation's size and last reply at once. So the compact offer, the near-limit warning and the automatic handoff work before Claude answers again.
- **Another computer's custom agents.** Custom agent channels (such as OpenCode) running on a linked computer were missing from its tab and from your phone. They now show.
- **Usage limit alerts kept coming.** When a plan limit's reset was given only as a time ("resets 11pm"), its alert was shown once and then never again on later days. Each day's window is now warned about.
- **Gemini usage on your other computers.** Gemini CLI usage now syncs to your other computers' Usage pages. Computers on an older Trace still read the rest of this computer's usage.
- **Codex past midnight.** A Codex channel that worked across midnight counted all of its tokens as today. Each day now gets what was used on it.
- **Round Table from the phone.** Giving a hierarchy Round Table a task from the phone no longer leaves its builder showing "working" while the planner plans.
- **Declining with a message.** If Claude withdrew its request just as you sent a message to decline it, your text was lost. It now goes back in the box.
- **Smaller fixes.**
  - Stopping a reply and sending a message at once says "Stopped", not that the reply failed.
  - The coaching page puts evening runs on the right day.
  - The phone says why the screen did not open in plain words.
  - Asking for an AI review of a prompt from another device needs **Can start and stop agents**, since it runs an agent on this computer.
  - A helper agent's transcript removed while Trace read it no longer delays usage updates or the session token limit.

1.58.0 makes Settings shorter and easier to find your way around, on the computer and on the phone.

- **One section at a time.** Settings was one long page. It now has six sections in a list on the left: **General**, **Agents**, **Alerts and budget**, **Phone and computers**, **Backup and data**, and **Updates and support**. Everyday settings come first, and the technical details are at the end.
- **Find a setting.** Type in the box at the top of Settings, for example "phone", "update", "budget" or "backup", and choose a result to go straight to that setting. It finds advanced settings too, and turns on **Show advanced tools** when you choose one.
- **Tidier rows.** Each setting shows its name and a line about it on the left, with its control on the right. Unsaved changes stay when you move between sections, and the save bar says which sections hold them.
- **Settings on the phone.** The phone has **More → Settings**, with the same sections and search. It can change the everyday settings: alerts, the daily budgets and the warning share, and (on a phone that may start and stop agents) what agents may do without asking. Everything else, such as backups, sync, pairing, hooks and updates, is changed on the computer only; the phone's search lists those with **Change this on your computer**.

1.57.1 makes chats end their turns cleanly with every agent.

- **No more cards stuck on "running".** When a reply ends, or a chat stops, a tool step that never reported back now shows as ended with no result, instead of spinning forever.
- **Claude's helpers keep their approvals.** When Claude ends its own turn while one of its helper agents is still waiting for your approval, that approval stays open instead of being closed early.
- **OpenCode and other added agents.** An approval left open when the agent's turn ends is withdrawn, so a late click can't answer something the agent no longer waits for. And when an agent offers only lasting choices (always allow, always deny), Allow now allows instead of being refused.
- **Codex.** Reports that arrive after Codex has finished a turn no longer add text to the next one.
- **Gemini.** The help for a Gemini chat's **Allow edits** now says that Trace also lets it run safe commands (looking at the project, its tests and build) unless Preferences turn that off.

1.57.0 brings ideas from T3 Code, another open-source app for running coding agents, to Trace's chats.

- **Chats pick up after an update.** Running chats no longer stop an update from installing. Trace closes them and starts them again on their conversations, and a chat that was in the middle of a reply is asked to check what it had done and carry on. This is skipped for a chat waiting for your approval or answer, one you stopped, and a Round Table (which still has to be stopped before an update). It needs **Start channels again when Trace opens** (Settings → Preferences), which is on unless you turned it off.
- **Auto permissions for Claude.** Claude Code chats and channels have a new level between **Allow edits** and **Full access**: **Auto**, Claude Code's own auto mode. Claude does routine work without asking and asks you about anything risky. If Claude's settings turn Auto off, the chat says so and Claude asks as usual. Other agents don't offer Auto; at a Round Table, a seat that isn't Claude takes it as Ask.
- **Usage limits, said plainly.** When Claude nears or reaches a usage limit, its chat says which limit (5-hour or weekly) and when it resets, on your computer's clock.
- **Answer an approval with words.** While Claude waits for your approval or answer in a chat, typing a message and sending it declines the request and tells Claude what you wrote, for example "Don't delete dist; clean build/ instead." This works on the computer, the phone and another computer's tab.
- **Undo tells the agent.** After **Undo last turn** (or **Redo**) on a chat, your next message to that agent starts with a short note that its last reply's changes were undone, so it doesn't build on work that is gone.
- **Compact a long chat you come back to.** A Claude chat over 200,000 tokens whose last reply is more than an hour old offers **Compact** or **Keep** above the message box. Compacting first makes your next message much smaller.
- **Clearer errors from Share this screen's administrator helper.** When Trace can't update the helper that controls apps running as administrator, it now says Windows' own reason instead of "code 1", and it waits for the old helper to close before replacing it.

1.56.0 lets you answer Claude's questions in a chat, and send Claude a message while it is still replying.

- **Answer Claude's questions.** When Claude Code asked you something in a chat channel (its multiple-choice questions), Trace showed it as an approval with Allow and Deny. Allow sent no answer, so Claude was told you had not answered. Now the question shows with its options: choose one (or several, where Claude allows it), or choose **Other** and type your own, then **Send answer**. **Skip** tells Claude you won't answer. This also works on the phone, and the alert says the question instead of "Approve AskUserQuestion".
  - **Full access still shows questions.** At Full access Claude Code asks no approvals, but its questions need you, so they still appear. A Round Table seat at Full access no longer answers them for you.
- **Send while Claude works.** In a Claude Code chat, Send stays on while Claude replies. Your message joins the reply under way, as in Claude Code's own terminal, and the chat says working until Claude has answered everything you sent. If you press Stop with a message waiting, Claude stops the current step and then answers that message; the chat says so. Codex, Gemini and agents you added still take one message at a time.

1.55.0 lets you choose OpenCode's model in Trace.

- **Choose OpenCode's model.** An OpenCode chat's settings now have a **Model** list: the models `opencode models` prints, or another typed in. Trace sets it when the chat starts, the way OpenCode's chat accepts it, and stops with the reason if OpenCode doesn't confirm it. Leave it on **OpenCode's default** to keep the model from OpenCode's own settings. OpenCode's terminal channel still has no model setting, since its terminal takes none.
  - **To get the list,** add `"models": { "listArgs": ["models"] }` to OpenCode's definition under **Agent setup → Agents** (docs/custom-agents.md). Any custom agent with a chat can now list models for its chat alone, without a terminal model argument.

1.54.0 fixes blank gaps in terminal channels on Windows, and explains how to add OpenCode as an agent.

- **Fewer blank gaps in Windows terminals.** Trace's terminals did not know they ran on Windows' console. When a channel grew taller, for example when a notice under it closed or the window got bigger, the new rows stayed empty instead of showing earlier lines again. They now show those lines.
  - **Text can still repeat.** When a reply is taller than its channel, Claude Code reprints all of it as it changes, in any terminal. A taller or maximized channel makes that less likely.
- **OpenCode as an agent.** OpenCode can be added under **Agent setup → Agents** as a custom agent, with no Trace update needed. Its chat channel gets permission levels (Ask runs in OpenCode's read-only Plan mode), shared memory, the channel tools and Round Table seats. Its terminal channel can continue conversations, but has no shared memory or permission levels, since OpenCode's terminal takes no options for them. For now OpenCode uses the model set in its own settings.

1.53.3 keeps shared memory working through Trace updates on Windows, and keeps the administrator helper of Share this screen up to date.

- **Shared memory survives updates.** After Trace updated, channels that kept running lost their shared memory tools (and the channel tools), and had to be ended and resumed to get them back. On Windows these now run from the background runner's own copy of Trace, which updates don't stop. Channels open while you install 1.53.3 still started the old way: end and resume them once after this update.
- **The administrator helper updates with Trace.** With **Also control apps running as administrator** on, Trace's updates left the helper in Program Files as it was, so a fix to it (like 1.53.2's, which stopped the `trace-input.exe` window) needed the option turned off and on. Now, when Trace starts after an update that ships a different helper, it sets the new one up itself: Windows asks permission once. If you choose No, the older helper keeps working, Trace says so, and it asks again the next time it starts.

1.53.2 stops Ctrl+Z from stranding agent channels on a Mac, and removes the window the administrator part of Share this screen opened on Windows.

- **Ctrl+Z no longer stops an agent channel on a Mac.** In a Claude Code, Codex, Gemini or custom agent channel on a Mac (or Linux), Ctrl+Z stopped the CLI ("Claude Code is suspended. Run `fg` to bring it back."). A channel has no shell to run `fg` in, so it stayed stopped, and what you typed showed under the last screen until you pressed Restart. Ctrl+Z now does nothing there, also when you type from another computer or the phone. Claude Code's undo is Ctrl+_. Terminal channels keep Ctrl+Z.
- **No more trace-input.exe window.** With **Also control apps running as administrator** on, a window titled `trace-input.exe` kept opening; closing it stopped the helper until Windows started it again. The helper now runs without a window.
  - **Turn the option off and on once** under Settings → Other computers after updating: Trace's updates never replace the helper Windows keeps in Program Files.

1.53.1 fixes turning off the administrator option of Share this screen on some Windows computers.

- **Turning off "Also control apps running as administrator" no longer fails with code 1.** On a computer where the option was first set up before 1.46, turning it off said "Windows could not remove the administrator screen service (code 1)", although everything had been removed. Trace now reports success when nothing is left, and still shows a real error when one stops the removal.
- **Dependency updates** with security fixes (follow-redirects, joi, vite).

1.53.0 lets you change a channel's settings from another computer, and shows a clearer reason when the administrator part of Share this screen cannot be set up or removed.

- **Channel settings on linked computers.** A channel on a linked computer's tab now has **Settings**: its name and, for an agent, its permissions, its model and Codex's reasoning effort, as on the phone. The same rules apply: permissions reach a running chat at once, and the model and effort change only while the channel is stopped. The Claude account, folder and budgets are still changed on that computer. It needs 1.27.0 or later there.
- **A readable reason when Windows' permission step fails.** Turning **Also control apps running as administrator** on or off under Settings → Other computers could fail with PowerShell's progress text ("Preparing modules for first use") shown as the reason. Trace now shows PowerShell's own error (or its exit code when it gives none), and says so when Windows' permission prompt was not answered within 2 minutes (it may open behind other windows).

1.52.0 sends long requests to terminal channels reliably, and adds a trial: terminal channels held by herdr-core.

- **Long requests are sent, not left in the prompt.** A request Trace types into a terminal channel (from another agent's channel tools, a task, a handoff or compact request, Start in order, a scheduled job) now goes in as a paste when the CLI asks for one, as Claude Code and Codex do, so its Enter sends it however long it is. A long one could be left unsent in Codex's prompt.
- **Trial: channels in herdr-core.** Trace can hold its terminal channels in herdr-core (`hc`, by herdrdev, open source) instead of its own background runner. That lets `hc attach` reach a channel from any terminal, over SSH too, and so may a phone SSH app (herdr has no phone app of its own; not tried yet).
  - **Off unless you turn it on:** with herdr-core installed, run `launchctl setenv CODING_HUB_HERDR ~/.local/bin/herdr-core` and reopen Trace.
  - **To turn it off:** `launchctl unsetenv CODING_HUB_HERDR`, then reopen Trace.
  - **After restarting your Mac,** run the `setenv` command again: macOS forgets it.
  - Channels keep running when Trace quits or herdr-core restarts, as with Trace's own runner.
  - See docs/background-runner.md, section 9.
- **For developers:** the desktop smoke test's clipboard checks run only on CI or with `CODING_HUB_TEST_CLIPBOARD=1`, because they replace the computer's own clipboard.

1.51.2 is the first Mac release signed with Trace's Developer ID and notarized by Apple, so Macs can update themselves from here on.

- **Macs update themselves.** Mac releases until now were ad-hoc signed, so a Mac could not install an update by itself. Settings → Application updates said **Manual updates**, and install on quit (1.51.0) never ran there. From 1.51.2 the Mac apps are signed and notarized, so macOS opens them without the Privacy & Security step.
  - **Install this version on each Mac from the downloads page, this once.** An ad-hoc copy cannot install a signed update. After that, Trace downloads updates by itself and installs them when you quit (with no channels left running in the background) or with **Restart and install**.
- **Windows** is unchanged.

1.51.1 fixes the project menu under All projects.

- **The open project is in the project menu again under All projects.** With All projects on, the menu left out the project that was open, so there was no way back to it from there. It is now listed first, with its channels; picking it shows only its channels again.
- **The first update that installs itself.** If this copy runs 1.51.0, this update can install when you quit Trace (Settings → Application updates → Install a downloaded update when Trace quits), instead of through Restart and install.

1.51.0 makes updates lighter: Trace downloads an update by itself and can install it when you quit.

- **Updates download by themselves.** With automatic checks on (Settings → Application updates), an update Trace finds is downloaded straight away.
- **Install when Trace quits.** A new setting, **Install a downloaded update when Trace quits**, is on by default. Quitting Trace installs a downloaded update, with no dialog and nothing to run.
  - **Windows:** it installs silently, also while channels keep running in the background.
  - **Mac:** it installs only when no channel is kept running in the background, because those channels run from the app being replaced. Otherwise **Restart and install** still does it.
  - It doesn't install if programs were left running after quitting, or, on Windows, while **Share this screen** is on (the installer would stop the screen service).
  - This copy still updates to 1.51.0 the old way. Install on quit starts with the update after it.

1.50.0 keeps a channel's context and usage counting through a restart of Trace, and fixes automatic checks and scheduled jobs.

- **Context, tokens and cost keep counting after Trace restarts.** A Claude Code channel the background runner kept running while Trace was closed stopped updating its usage when Trace closed, so its header could show 49% while Claude Code said 92%; its token limit also went unenforced. Trace now remembers how far it read each conversation and picks up there, so what the agent did while Trace was closed counts too, once. A channel already running before this update counts from when Trace takes it up again; its header is right after its next reply. Codex channels kept through a restart are not followed yet.
- **Automatic checks:**
  - A pass now covers only the files as they were when the checks ran. A file changed during a run could be counted as checked, also for a task's pull request; such files are checked once more.
  - Two runs for one project no longer overlap.
- **Scheduled jobs:**
  - A job you delete while another job is starting no longer runs.
  - **Send first request** on a scheduled run's channel now sends the task as the Tasks board does, so Trace tracks it to completion. Before, it typed only the task's text, and the task stayed in To do.
  - It waits while the agent is asking you something, and says why it did not send.
  - It goes away once the task is sent from the board, finished, removed or given to another channel.

1.49.0 fixes **All projects** and how channels behave across projects, and fixes what a review of 1.45 to 1.48 found.

- **All projects says so.** While it is on, the project button at the top left says **All projects** (it named the open project); its tooltip names the project new channels open in. Jumping to a channel (its status bar chip, Alt+1–8, Needs you, a notice) no longer switches your project while its tile is already shown. Opening a project any way, the open one too, turns All projects off.
- **Tiles fit when you switch.** Turning All projects on or off, or opening another project, lays the tiles out to fit the channels shown. A layout you drag or resize while a project's channels show is kept.
- **Across projects:**
  - Notices no longer go missing or show twice for channels while another project's channels are hidden, and a jump scrolls to its tile.
  - Changes and Files open on the project you switched to, not a channel of the last one.
  - A channel maximised in another project is not kept maximised (after a switch, turning All projects off, or a restart).
  - A channel moved into a new isolated worktree stays in its repository's project.
- **Automatic handoff:** after a compaction, the next climb no longer says "Handoff saved" before it is asked. A compaction refused because the agent was busy is tried again at the next turn's end, and not once it is back under the limit. A Round Table seat whose table is not open shows **Write handoff**, since Trace cannot ask it.
- **Projects between computers:** each project's GitHub remote is read in the background (a slow folder froze Trace for up to 3 seconds each), one added later is shared without a restart, a project open on this computer is never offered to clone, and nothing is offered while sync is off.
- **Smaller fixes:** the project menu lists the last ten projects, as 1.46 said (it showed six). Settings → Terminal has **Smaller on a laptop's screen**, on by default, to keep font size 13 on a laptop (this computer only). The Accessibility card shows Cmd for the command menu on a Mac.
- **For developers:** Round Table handoff tests no longer depend on the order they run in.

1.48.0 tidies Trace's design after a full review, and keeps coaching tips on the AI coaching page instead of under each channel.

- **Live coaching tips are listed on AI coaching only.** They no longer show under each channel, on a linked computer's tab or on the phone; the checks still run on this computer, as before.
- **Shorter cards.** Settings, Event hooks, Sync, Phone, Other computers, Updates, Backup, Scheduled jobs, Accounts, Shared rules, Shared memory, Projects, MCP and skills, and AI coaching say what a card does in one line, with the details under **How this works** or a help mark. Warnings that protect you are kept. Trace plugins' notice is a warning banner.
- **Mac forms on a Mac.** Shortcuts show Cmd (Cmd ⇧ P for the command menu, Cmd O, Cmd ⇧ N), and folder fields show Mac paths as their examples.
- **Smaller fixes:**
  - The **Needs you** list has a heading with its count.
  - Files, Changes, Session history and Accounts have one **Refresh** button and no extra Back button.
  - A channel's header shows "ctx" after its context amount.
  - A channel's state badge stays centred.
  - **Usage** says when no engine used tokens in the window.
  - Trace plugins' **Install from GitHub** row lines up.
  - Scheduled jobs use the page's full width.
- **For developers:** flaky unit tests fixed. An auto-memory test waited a fixed time instead of for its Git baseline, and the heavy Git and process tests get 60 seconds. Vitest no longer collects agents' worktrees under `.claude/`.

1.47.0 brings the automatic handoff to Round Tables, makes Start in order's first request safe with Codex's startup questions, stops Windows channels completely, and prepares chats to keep running after Trace closes.

- **The automatic handoff now covers Round Table seats.** Near the end of its context, a Claude Code, Codex or Gemini seat at a discussion table is asked for its handoff on its own once the table rests, and compacted once it is saved. Nothing of that turn goes to the other seats, and a message you send meanwhile waits for it. A Gemini seat now reports how full its context is, and is compacted with agy's own compact command. A hidden seat shows on its lead's tile and in Needs you. Not tried yet with real agents at a table.
- **Start in order no longer loses a first request to Codex's startup questions.** After a question such as trusting the folder is answered, Trace waits for 10 quiet seconds (not 3) before typing, because Codex can show its review of a new hook a few seconds later. If one of those questions appears just after the request was typed, the tile offers **Send first request** again.
- **On Windows, stopping a chat channel, or a terminal with the background runner off, also ends programs it started that left its process tree** (job objects, as the background runner already did).
- **Chats can run in the background runner** (not used yet): the runner can start a chat with plain pipes and keep everything sent each way, in order (8 MB a chat), so a later release can keep chats running while Trace is closed and take them up again. A runner kept across this update keeps showing its terminals.
- **Fixed on a Mac:** a Trace that opened again could delete the background runner's own files when Trace's storage folder was reached through a link.
- **For developers:** tests no longer put Trace's message boxes on your screen; on CI runners the test window is shown again. `CODING_HUB_CONPTY_DLL=1` tries node-pty's bundled ConPTY on Windows (experimental, off by default; see docs/troubleshooting.md).
- **Not tried yet:** the Round Table handoff with real agents at a table, and the Windows job objects and ConPTY switch on a real Windows PC (they are checked by the Windows release candidate).

1.46.0 organises channels by project, syncs your projects between computers, and makes controlling administrator apps over screen sharing safe.

- **Channels by project.** The grid shows the open project's channels only. A channel belongs to the folder it works in (a worktree to the repository it came from). Opening another project keeps the open one's channels with it, and the other projects' channels keep running. The project menu lists each project with channels, and **All projects** shows every channel at once. A channel's status bar chip, Needs you or a notice opens its project. Changing a channel's folder in its settings no longer moves it out of sight while you type; it joins its new folder's project the next time you switch.
- **Recent projects**, the last ten opened on this computer, are in the project menu, one press each. **Changes** and **Files** open on the folder of the channel you last used when it is not the project's.
- **Projects sync between your computers.** With device sync on, each computer shares its recent projects that have a GitHub remote. The project menu offers another computer's project that this one has not opened, to clone here into a folder you pick.
- **Controlling administrator apps over screen sharing is no longer a way into administrator rights.** **Also control apps running as administrator** used to run Trace itself as administrator, from files your account can change. It now sets up a small helper in `Program Files\Trace Input`, which only administrators can change, checked against the copy in this Trace before Windows asks. The helper does nothing but press keys and move the mouse. If you use the option, turn it off and on once to move to the helper; Settings says so until then.
- **Fixed:** a Round Table set up from an idle channel with its own folder listed the project's Codex models instead of its own folder's.
- **For developers:** tests and checks no longer open Trace on your screen (`CODING_HUB_TEST_HIDDEN`, on in every smoke test); the chat streams' ids can be given from outside, for the background runner's chats (`docs/plans/runner-chat-channels.md`).
- **Not tried yet:** the administrator helper on a real Windows PC (it is built and checked by the Windows release candidate), and project sync between two real computers.

1.45.0 gives the terminal more room on a laptop, shows the automatic handoff as it happens, and makes sure typed requests reach Claude Code.

- **More room for the terminal.** The check result and **Undo last turn** share one row, and a passed check goes after 8 seconds (a failure stays until you close it). A channel 560 px or wider shows its context, tokens and activity in its header instead of a row under the terminal. Sent pictures are one slim line. On a laptop's screen (under 1600 points wide), terminals left at the default font size 13 show at 12; a size you set yourself is kept. In a laptop-sized window a channel's terminal gains about four lines.
- **Claude Code's status line is no longer an empty row.** Trace sets Claude's status line to learn its context window; it now shows the model and how full the context is ("Opus 5.5 · context 56% of 1M").
- **The automatic handoff shows what it is doing.** Near the end of its context, a channel shows **Handoff at turn end**, **Handoff asked**, **Handoff saved**, and then "Handoff saved, then compacted", and Needs you says the same. **Write handoff** stays where Trace does not ask: Gemini, Round Tables, automatic memory off, a budget limit, or an agent that did not save one.
- **Fixed: a chat near its context limit was never compacted** after saving its handoff: each turn was counted twice, so Trace stopped waiting for the handoff too soon. Checked with real Claude Code and Codex chats filled past 80% (compacted to 3% and 0%).
- **Fixed: requests typed into Claude Code were often left unsent** (Start in order's first request, a tile's first request, messages from the channel tools and the VS Code extension, the handoff request). Claude Code takes a burst of typing as a paste, in which Enter is a new line; the Enter now goes on its own a moment later. Checked with real Claude Code: Start in order started it on reopening Trace, its request was sent, and the automatic check passed on its fix.
- **Fixed: Start in order could type into an agent's startup question.** Codex's folder trust question (Enter trusts the folder) and its hook review ("t" trusts every hook) now count as waiting for you, as Claude Code's trust question already did: the channel shows Needs you and the request waits. Not solved yet: when Codex opens the hook review a few seconds after the trust answer, a request sent in between can be lost under it.
- **Tried:** unit tests, the desktop and design smoke tests, and the real checks above; also Gemini and Codex at one Round Table (Codex driving, Gemini reviewing).

1.44.1 asks you less often: agents run Trace's tools that only look, and its shared memory tools, without asking, and Gemini chats run the safe commands as Gemini terminals do.

- **Claude Code no longer asks before Trace's tools that only look** (list and read channels, wait for a channel, list tasks), as Codex and Gemini already did. Sending a message to a channel, adding or updating a task still asks. Checked with the real Claude Code: a chat listed tasks without asking, and asked before adding and updating one.
- **Claude Code no longer asks before the shared memory tools** (read notes, save a handoff, list and resolve open items and decisions), as Codex and Gemini already did. Checked with the real Claude Code: a chat listed open items and saved a handoff with no approval; without the change, both asked.
- **A Gemini chat or Round Table seat at Allow edits runs the safe commands without asking** (Settings → Let agents run safe commands without asking), and Trace's own tools that a Gemini terminal runs without asking. As in a terminal, a command must be written exactly as listed: `git status` runs, `git status && rm -rf src` asks. Checked with the real Gemini (agy 1.5.16) at a table Gemini led.
- **Tried:** unit tests, and the two real checks above.

1.44.0 adds Review again, catches a turn's end a CLI forgot to report, compacts chats after their handoff, and lines up emoji in terminals.

- **Review again.** When a hierarchy Round Table's final review still asks for changes after its two rounds, **Review again** on its bar runs one more round: the builder makes the changes, the reviewers check them, and the final review runs again. Up to five final reviews per task.
- **A turn's end that the CLI did not report.** When a Claude Code or Codex terminal stops showing work and stays quiet for 8 seconds without saying its turn ended, Trace ends the turn itself, so Done, tasks and automatic checks are not left waiting. A turn's end is never counted twice. Any agent whose CLI sends OSC 7501 status, as Gemini does, is read the same way.
- **Chats are compacted after their handoff.** Near the end of its context, a Claude Code or Codex chat that saved its handoff is compacted, as terminal channels already were. The conversation shows `/compact`.
- **⚠️ and ✔️ line up in terminals.** Emoji made wide by a variation selector now take the two columns the CLIs draw them in, so the text after them is no longer a column off.
- **Fixed: a Codex chat refused Trace's tools that ask first** (send a message to a channel, add or update a task) without showing you anything: Codex now asks through a question Trace did not answer. They come as approval cards now. Checked with codex-cli 0.172.0: list, add and update a task from a Codex chat.
- **Fixed: Gemini at a Round Table, or as a chat, stopped as it started** when set to Allow edits (the default): since 1.39.0 Trace gave it a terminal-only setting that its chat mode refuses (seen with agy 1.5.16; whether older agy versions refused it too was not checked). A Gemini chat or seat at Allow edits now asks before every command with an approval card; the safe commands run without asking only in a Gemini terminal. Checked with the real Gemini (agy 1.5.16) and Claude Code: Gemini reviewing a discussion, Gemini leading one, and a hierarchy with Gemini challenging and reviewing, and with Gemini planning and giving the final review (it approved).
- **Fixed:** a click on a channel's Controls could miss while a busy chat's state word changed (Working, Done, Your turn), because the word changed the header's layout under the pointer. The state stays one width now.
- **Prices** checked against Anthropic's, OpenAI's and Google's pages on 2026-11-25: unchanged.
- **Tried:** unit tests (each new behaviour), the desktop and terminal smoke tests, `/compact` in Claude Code's chat mode with the real Claude Code (2.1.332), and the emoji widths on Node 22 and 24.
- **Not tried yet:** Review again with real agents, the turn-end check with a real CLI that missed its signal, and Codex's compaction with the real Codex.

1.43.0 keeps your computers reachable from each other, and makes **New channel** shorter.

- **Open Trace when you sign in.** Trace now starts in the tray when you sign in, so your phone and other computers can reach this computer after a restart or an update, without anyone opening Trace. It's on by default, set on each computer: Settings → Preferences → **Open Trace when you sign in**. On Windows it is **Trace** under Settings → Apps → Startup; if you turn it off there, Trace leaves it off.
- **Ask before quitting.** While a phone or another computer can reach this one, Trace's **Quit** (in the tray, and Cmd+Q on a Mac) asks first and offers to keep Trace in the tray instead. **Don't ask again** turns it off. Shutting down or signing out of your computer never asks.
- **Open Trace on your other computer.** When your Windows PC can't be reached because Trace is closed there, its tab here offers **Open Trace on** it. With **Share this screen** on, the PC's screen service, which runs from sign-in, starts Trace in its tray, and the tab connects by itself. Only your linked computers can ask; phones can't. On a Mac, or when the computer is asleep, the tab says what to do instead. The PC needs 1.43.0 for this.
- **Gemini in Accounts.** Accounts → Command-line tools now lists Gemini (`agy`) with its sign-in state, and **Connect Gemini** starts it in the sign-in terminal. When you sign in, choose your Google account and the free or individual option: Google Cloud and Pay As You Go ask for a Cloud project, and quitting at that step leaves Gemini signed out. Fixed on the way: the Accounts check never ran for Gemini, so it showed as not verified even when signed in.
- **A shorter New channel.** One row per agent, with **CLI** or **Chat**, and one **Round Table** row with **Discussion** or **Hierarchy**. Agents you added get the same row when they have a chat. The phone's **+** menu has the same rows.
- **Fixed:**
  - **A chat that continued after Restart showed no reply.** The first answer after a restart got the same name as the first answer before it, so it was added to that old message, or dropped when the words were the same. This hit chats with agents you added and Gemini chats. Also, when such an agent changed its own mode between turns, the next message now goes instead of waiting forever.
  - **Memory listed commits on a remote branch called "origin"** that does not exist, with git 2.48 and later.
  - **A phone that reconnected took a channel's size back**, even while you were typing at the computer. Now it waits until you touch the channel on the phone.
  - **Error lines showed leftover terminal codes** before the message (`1u1uu4;0m q`), from what Codex sends as it exits.
  - **The restart line said "Claude"** for every agent; it now names the one in the chat.
  - **Gemini tasks:** **Start in worktree** offers a Gemini chat, and Tasks and scheduled jobs no longer say Trace can't read Gemini: it reads TASK COMPLETE from its screen, and other agents can read its replies.
  - **The app preview covered Trace's own menus and dialogs** that opened over it; it now steps aside while they are open.
  - **A notice raised to the top could cover the header of the terminal** you were working in; a failed Round Table partner's notice is shown when its lead's Round Table bar is out of view.
  - **An agent whose program is its chat server** (like Claude Code's ACP adapter) is offered as a chat only, not as a terminal that would only show the protocol.
- **Tried:** unit tests (the screen service only opens Trace for a linked computer's key, at most once in 20 seconds, and refuses phones, Funnel and sharing turned off); the desktop and Round Table smoke tests; and Trace started hidden (`--hidden`) loads its window without showing it.
- **Also tried:** the restart fix with the real Claude Code ACP adapter (the chat continued the conversation after Restart), and Gemini's Accounts row with the real `agy`.
- **Not tried yet:** the sign-in entry in an installed Trace on Windows and on a Mac, the Quit question by hand, and opening Trace on a real Windows PC from the Mac. The phone's reconnect change was not tried on a phone.

1.42.0 shows your other computer's conversations, and resumes them there.

- **History on another computer's tab.** Open your other computer's tab and choose **History**: its Claude Code, Codex and Gemini conversations are listed, newest first, with a filter by title, folder or agent. **Resume** continues one on that computer: it is added there as a new channel, which shows on its tab here, ready to start.
- **Why not on this computer?** Each CLI keeps its conversations in its own folder on the computer that ran them, filed under the project's path there (`C:\Users\…` on Windows, `/Users/…` on a Mac). Trace does not copy them between computers, so a conversation always continues where it was held. Your phone's **History** already worked this way.
- Needs Trace's window open on the other computer. Only this computer needs 1.42.0: the other one answers from Trace 1.16 on.
- **Tried:** unit tests, including a stand-in for the other computer, a list it cannot read, and an older Trace there.
- **Not tried yet:** the tab with two real computers, and the screen by hand.

1.41.1 makes Codex start again in projects where shared memory was installed into the project.

- **Fixed: Codex stopped as it started.** In a project where **Memory** → install into project had added Trace's memory server to `.codex/config.toml`, every Codex channel quit at once with "failed to load workspace requirements: invalid data". Trace passed Codex only an approval for that server, which Codex does not join to the project's own entry. Trace now passes the whole entry again, with the project's own memory key, so the channel uses the same notes as before.
- **Tried:** unit tests; and with the real Codex (0.164.0 and 0.172.0) in such a project: the old start fails, the new one starts, and Codex used the shared memory without asking.
- **Not tried yet:** the packaged app on Windows with a project set up this way.

1.41.0 completes agents you add yourself (Agent setup → **Agents**).

- **From a list.** **Add an agent** → **From a list**:
  - **Show shared agents** lists ready-made agents that people share on GitHub. Nobody reviews that list, so check each one yourself.
  - You can also paste a GitHub address.
  - The agent you pick opens in the usual form. Nothing runs until you save it and confirm the program in the system dialog.
- **Your agents follow you.** Agents sync between your computers with your other settings.
  - One that arrives from another computer stays **Off** until you check it and turn it on there.
  - When both computers change the same agent, the newer change wins. The older version is kept in Trace's backups.
- **Chat and Round Tables.**
  - An agent that speaks the Agent Client Protocol, the one Gemini uses, gets a **<Name> chat** in **New channel**, on the computer and the phone.
  - It can take any Round Table seat, including leading and making the changes.
  - At **Ask** it only reads: a file change it asks for is declined, and the chat says so.
  - **Draft it for me** fills this in when the program's help mentions it.
- **Continue a conversation from a list.** In a custom channel's settings, **List its conversations** shows the agent's past conversations to pick from, when its program can list them.
- **First request with the start.** Start in order and scheduled jobs give an agent its first request as it starts, when its program takes one that way.
- **Another computer's tab** offers that computer's agents in **New channel**.
- **Clearer settings.** An agent without permission levels says so instead of showing an empty list, on the computer and the phone. The Usage page says that usage isn't tracked for agents you add, since each program reports it differently.
- **Fixed:** a test that checks a channel resumes after Trace restarts sometimes failed on its own. It now reads the channel's saved output.
- **Tried:**
  - Unit tests and every smoke test, with stand-in agent programs.
  - The real Gemini (agy 1.5.16), defined as a custom agent and driven through the new chat code: at Ask it changed nothing in the project, and at Allow edits it wrote the file it was asked to.
- **Not tried yet:**
  - A real shared agent on GitHub.
  - Sync between two real computers.
  - Another ACP agent than Gemini.
  - The new screens by hand in the running app.

1.40.1 makes Ask mean read-only for Gemini.

- **Gemini at Ask only reads.** In a terminal and in a chat, Gemini at **Ask** now runs in its plan mode: it answers questions and makes plans, but does not change your files. If it still asks to change a file, Trace says no and tells you so in the chat. To let it edit, choose **Allow edits**. A Round Table led by Gemini at Ask discusses but does not edit. Claude Code and Codex are unchanged.
- **Tried:** unit tests; and with the real Gemini (agy 1.5.16), asked in plan mode to create a file and change another, it changed neither.
- **Not tried yet:** a Gemini chat at Ask inside Trace with the real Gemini.

1.40.0 lets you add any command-line agent to Trace yourself, without waiting for a new version of Trace.

- **Add an agent.** Agent setup → **Agents** → **Add an agent**. There are three ways:
  - **Draft it for me:** Trace reads the program's help, and your Claude Code writes the description.
  - Fill in a short form.
  - Paste a definition.
- **Before it's saved:**
  - **Test start** shows what the program prints.
  - A system dialog shows the exact program and arguments Trace will run. Nothing is saved until you confirm.
- **What the new agent gets:**
  - Its own **New channel** entry, colour and initials, on the computer and the phone.
  - A model list and permission levels, when its program has them.
  - Needs you and Done.
  - The automatic checks, Undo last turn, Start in order, scheduled jobs and Tasks.
  - Shared memory and the task tools, when the program accepts MCP servers.
- **Safe by default:**
  - Trace runs the program directly, never through a batch file or a shell.
  - A definition changed by hand, or copied in from elsewhere, stays **Off** until you confirm it again.
- **Tried:**
  - Unit tests.
  - The desktop and productivity smoke tests, with a stand-in agent program.
  - **Draft it for me** with the real Claude Code against the real Gemini (agy): it wrote a correct definition, with models, permission levels and resume, and it needed no fixes.
- **Not tried yet:**
  - A real third-party agent program running as a custom channel.
- **Not in this version** (planned):
  - A shared list of ready-made definitions.
  - Syncing definitions between your computers.
  - Usage and cost, a chat view, and Round Table seats for custom agents.

1.39.1 puts chats in **New channel**.

- **Claude Code chat, Codex chat and Gemini chat** are now in **New channel**, on the computer and the phone, beside the terminal versions. A chat shows the conversation in Trace's own view, with approvals as cards. Before, a chat came only from a Round Table, a task or a scheduled job. A Gemini chat follows its permission level as a Gemini seat does; at Ask, Gemini's own settings decide whether it asks before edits.
- **Tried:** unit tests, and the desktop and phone smoke tests with the new menus. **Not tried:** a plain Gemini chat with the real Gemini inside Trace.

1.39.0 adds a safety net and more automation, and makes Gemini a full peer of Claude Code and Codex.

- **Undo last turn.** Before each turn, Trace keeps a hidden copy of the project's files for every agent channel in a Git project: Claude Code, Codex and Gemini. **Undo last turn** on the channel puts every file back as it was before that turn, and **Redo** takes it back. Files your .gitignore leaves out are never touched, and Trace never changes your commits, branches or staged files.
- **A finished task becomes a pull request.** When a task moves to Ready for review in a project on GitHub, Trace waits for the project's checks to pass, then saves the changes on a new branch, pushes it and opens a pull request. The description has a plain summary, and the link appears on the task. If something is missing, such as no GitHub sign-in or failing checks, nothing is sent and the task says why. It never pushes to the main branch. Turn it off in Settings → Preferences → **Open a pull request when a task is ready for review**.
- **See your app inside Trace.** When a channel starts a dev server that prints a local address (`http://localhost:5173`), Trace opens the app beside your channels in a locked-down view. The channel's **Preview** button reopens it. On the phone, the channel's preview shows a live picture of the app.
- **Scheduled jobs.** Tasks → **Scheduled jobs**: give Claude Code, Codex or Gemini a request every day at a time, on chosen weekdays, or every few hours, for example "update dependencies and run the tests". Each run opens a fresh channel and shows on the Tasks board. Trace must be running; closing its window keeps it running in the tray.
- **Fewer approval prompts.** At Allow edits, Claude Code and Gemini run commands that only look at the project (git status, diff and log) or run its own tests, typecheck, lint and build without asking first. Anything else still asks. Gemini's rules match a command exactly as written. Turn it off in Settings → Preferences → **Let agents run safe commands without asking**.
- **Getting started.** A small guide at the bottom right ticks itself off as you open a project, start an agent, ask it something, see your project checked and set up the phone. Hide it with ×; the command menu shows it again.
- **Gemini, like the others:**
  - **Shared memory:** handoff notes at launch, and the memory, channel and task tools, through a small "trace" plugin that Trace keeps for agy. Your own agy settings are untouched.
  - **Search:** its past conversations are searchable in Session history, and its **Conversation** view works on the computer and the phone.
  - **Tasks:** it takes tasks, in a terminal (Trace reads TASK COMPLETE from its screen) and in a chat.
  - **Round Tables:** it can lead a Round Table and be the seat that edits. A table led by Gemini shows in a Gemini chat channel, and its edits follow the table's permission level. At Ask, Gemini's own settings decide whether it asks before an edit.
  - **Everything else from 1.38 and 1.39** works with Gemini too: the automatic checks, Start in order, Undo last turn and safe commands.
- **Fixed: Done and Needs you stayed after you had looked.** A channel whose turn ended while Trace was in the background was cleared only by clicking into it again. Typing in it, or coming back to Trace with that channel selected, now clears it too.
- **Tried:**
  - Unit tests for every change.
  - With the real Gemini (agy 1.5.15 and 1.5.16): its permission rules, the plugin's memory tools and launch notes, where its conversations are stored, its agent-protocol modes and approvals.
  - All desktop smoke tests, including a new app-preview step.
- **Not tried yet:**
  - A Gemini-led Round Table with the real Gemini inside Trace.
  - A pull request opened on github.com.
  - Scheduled jobs and Undo with the real agents over a day's work.
  - The phone's app preview on a real phone.

1.38.0 does more on its own and shows less you don't need, with ideas taken from herdr's plugins.

- **Simple by default.** Menus, the command menu and Settings show only the everyday parts. AI coaching, verification profiles, shared memory and rules, MCP servers, event hooks, engine and worktree details, model pricing and a few preferences come back with **Settings → Show advanced tools**. Nothing was removed.
- **Your project is checked after each agent turn.** When Claude Code, Codex or Gemini ends a turn that changed files, Trace runs the project's own checks: its `typecheck` and `test` scripts in package.json, or `cargo test`, or `go test ./...`. The result shows on the channel. A failure goes back to that agent to fix, up to 3 times in a row, then it is over to you. Turn it off in Settings → Preferences → **Check the project after each agent turn**. The checks are the project's own commands, run as you. A project without such scripts is not checked.
- **Start in order.** Give channels a step (each channel's settings → Start in order). A shell can have a command typed once it starts, an agent a first request, and a step can wait for a text in its output, such as a dev server's "ready". Channels with a step start on their own, lowest first, when the workspace opens (unless channels are already running) and when a template is applied. An agent's first request is sent once it is ready, after any trust prompt. **Start in order** on the top bar runs it again.
- **Speak a message on the phone.** A microphone next to Send, in terminal and chat channels. Your words fill the box, and nothing is sent until you press Send. It uses your phone's speech service: Apple's on an iPhone, Google's on Android.
- **Search inside past conversations.** Session history → Native: type some words and press **Search inside conversations** to find every Claude Code and Codex conversation that mentions them. The matching lines are highlighted, with Resume in a new channel. It searches what you and the agents wrote, not tool output. Gemini's conversations are not searched.
- **Commit history on Changes.** **History**, next to **Uncommitted**, shows the latest 200 commits with a branch graph and labels for HEAD, branches, remote branches and tags. Choose a commit to see its message and the files it changed. It only reads the repository.
- **Agents can use the Tasks board.** Claude Code and Codex channels can list their project's tasks, add one to To do, and move one to Working or Ready for review with a signed note. Only you mark a task Done, remove it, or change its title. Each change asks your permission as the CLI usually does. It is on by default; turn it off in Settings → Preferences → **Let agents read and update Tasks**.
- **Send code from VS Code.** Settings → VS Code → **Connect VS Code** installs Trace's extension. In VS Code, right-click selected code, choose **Send to a Trace channel**, pick a running agent and say what to do. The code arrives with its file and lines. There are no keys to copy: the extension finds Trace through a key Trace writes for your user only. A channel waiting for your approval is not sent to.
- **Gemini is called Gemini,** as Claude Code and Codex carry no "CLI". Channels still named "Gemini CLI" count as the default name.
- **Fixed:** a flaky failure in a release build. When Git's output passed its limit, Trace stopped only the first Git process, and the rest kept running in the repository.
- **Tried:**
  - Unit tests for every change, including the automatic checks with real npm scripts and the editor bridge's refusals.
  - VS Code's own installer installing the extension into a test folder.
  - All desktop smoke tests, with the advanced views reached through the new switch.
- **Not tried:**
  - Dictation on a real phone.
  - The automatic checks and Start in order with the real Claude Code and Codex.
  - The extension used inside a real VS Code window.
  - History on a very large repository.

1.37.0 installs Trace plugins from GitHub.

- **Install from GitHub** on Skills & plugins → Trace plugins: `owner/repo` (or a folder inside it), with an optional branch, tag or commit. Trace fetches it with this computer's Git, so private repositories work when Git is signed in to GitHub here; Trace never sees a token.
- **A preview before anything runs:** the exact commit, what it may ask Trace to do, every command it may run, and its files. Install asks once more in a system dialog, then runs its build steps.
- **Updates you choose:** a daily check (or **Check for updates**) shows **Update to …**; the update preview lists commands added or removed and new permissions. The version before is kept for programs still running it.
- **Browse** finds repositories with the topic `trace-plugin` on GitHub. Nobody reviews that list.
- **Tried:** unit tests against real Git repositories (preview, install with a build step, a failed build or a refusal installing nothing, update detection and its preview, the version kept, removal) and the input checks; the productivity smoke test installs a plugin from a repository through the page. **Not tried:** github.com itself and a private repository (the tests use local repositories in GitHub's place).

1.36.0 keeps terminal channels running after Trace quits, crashes or updates, brings them back when it opens, and makes the phone app usable.

- **Closing Trace by mistake no longer stops your agents.** Claude Code, Codex and Gemini CLI terminals, and shells, now run in a small background part of Trace (the runner). Quit, a crash or an update leaves them working; when Trace opens again each one is back in its tile, still running, with what it wrote meanwhile on screen. Settings → Preferences → **Keep channels running after Trace quits** (on by default, the installed app only) turns it off.
- **Stopping them:** each channel's **Stop**, or **Stop all channels and quit** in the tray menu. Restarting the computer stops them, and **Start channels again when Trace opens** brings the agents back on their conversations, as before.
- **Approvals still reach you** for a channel that kept running: Trace's hook servers come back on the ports they had, with each run's token, and the screen check from 1.35.3 is there if a port was taken.
- **Not followed again for such a channel:** its per-run usage entry and a session token limit. The run's log also lacks what it wrote while Trace was closed. Chat channels still stop when Trace quits.
- **On Windows, updates install while channels run:** they no longer wait for channels in the runner to stop, and the updated Trace takes them up. A Mac update still waits for them.
- **Stopping a channel on Windows ends everything it started,** including programs that left its process tree, which a process-tree stop missed: the runner puts each channel's program in a Windows job object, through a small helper that ships with Trace (`trace-jobs.exe`, built from `native/trace-jobs.c`).
- **The phone app, after herdr:**
  - **No more unreadable text.** A channel on the phone is drawn at the phone's size whenever you use it there (open, touch, type). If you then use it at the computer, the phone shows the wider screen at your text size, to swipe sideways, and a touch brings it back. **Desktop size** and **Fit to phone** are gone.
  - **Nothing takes the size by itself:** waking the phone, reconnecting or the screen turning waits for a touch.
  - **More room for the terminal:** one row of keys (Enter, Esc, Ctrl C, ↑, ↓, **More**). More holds the rest of the keys and the tools, and stays as you leave it.
  - **☰ switcher** in a channel's header: every channel, those that need you first, with their count on the button.
  - **Busy channels:** a phone that falls behind gets the screen as it is when it catches up, instead of a backlog. While no computer answers, the last screen stays, dimmed, and typing waits.
- **Fixed: Trace could freeze behind "A JavaScript error occurred in the main process"** (from 1.35.3). The screen check's off-screen terminal kept no lines above the screen, and in that setting the terminal library can fail after a channel is resized; the error stopped Trace until the box was closed. It now keeps one line, and a test repeats the sequence that failed.
- **Fixed: a channel restarted while the phone shows it** sometimes lost its first lines on the phone, when they arrived before the updated channel list.
- **Plugin tiles:** **New channel** lists the tiles of the plugins that are on (a plugin's `tiles` in its manifest). A plugin tile is a channel running that plugin's program, which Trace finds in the installed manifest; the window only names the plugin and the tile. It starts, stops, moves and shows on the phone like a Terminal channel, and is saved with the workspace; if its plugin is gone or off, starting it says so.
- **Why a copy:** the runner runs from its own copy of the files it needs in `~/.coding-hub/runner/kits/` (about 265 MB on Windows), because Trace's installer stops everything running from its install folder before an update.
- **Tried:** unit tests for the runner's protocol, its output buffer, the runner, Trace's connection to it, the copy, PtyManager taking a channel up, and the hook servers' ports; `npm run test:runner` (a real terminal kept while nothing is connected, from a real copy, with the runner leaving when idle); and a new end-to-end test that kills Trace's main process while a channel runs, opens Trace again, and finds the channel back with its screen, answering, and then stopped from Trace. On Windows, the runner test also stops a program whose detached child left its process tree and checks the child ended. The phone smoke test checks the phone's size on use, the computer's size shown at the chosen text size, waking without taking the size, More, the switcher, the dimmed offline screen and the 320 px layout; a unit test checks a phone that falls behind gets a fresh screen, not a backlog. The desktop smoke test passes with the runner off.
- **Not tried:** an installed build being updated while channels run; a Mac (the runner runs from Trace's own Electron there for now); real Claude Code and Codex hooks after a restart.

1.35.3 reads Claude Code's and Codex's screens as a second check of what they are doing, with rules taken from herdr:

- **An approval the CLI did not announce still shows as Needs you.** If Claude Code shows its confirm or select form, or Codex shows "Allow command?" or "Action Required", and the CLI's own signal (Claude's hook, Codex's notice) did not say so within 5 seconds, the tile says Needs you with the question from the screen.
- **A "Needs you" left behind clears itself** once the screen shows the agent working again (its spinner in the title, or "esc to interrupt"). herdr moved to reading the screen after the same signals left panes stuck.
- **Strict on purpose:** only those known forms count as waiting, and a change counts only when read twice in a row, so a passing line of output does not raise anything.
- **Tried:** the unit tests (each rule on sample screens, including look-alike text that must not count; a change counted only when read twice), and the desktop smoke test: a stand-in Claude Code draws its approval form without its hook, the tile shows Needs you with the question, and drawing its working line clears it. The workbench, enterprise, remote, productivity, table seats and design smoke tests pass.
- **Not tried:** real Claude Code and Codex releases beyond the screens in herdr's rules; their wording can change.

1.35.2 replaces the rules for whose size a channel has with herdr's single rule:

- **A channel is drawn at the size of whoever last used it.** Using it means typing in it, clicking into its tile, or, on the phone, opening, touching or typing in it. Showing it does not count, and neither does the computer being idle or Trace being in front. This replaces the idle timers, the "in front" check from 1.34.0 and the phone's quiet time, which together made channels shrink and bounce back while you only read them.
- **On the desktop:** typing in a channel's tile or clicking into it takes the channel back from a phone or another computer.
- **On the phone:** nothing changes in use. Opening a channel, touching it, typing, or **Fit to phone** takes it; leaving it, locking the phone, or **Desktop size** gives it back. A computer merely being used, anywhere, no longer takes it from the phone.
- **On another computer's tab:** its tile's size is used once you type into that tile, not while it is only shown. Before, it was used whenever nobody had touched this computer for two minutes.
- **Tried:** the unit tests (a viewer that only watched takes the size once it types; the desktop takes it back on focus; a linked computer's tile takes it once typed into and steps back when its phone leaves), and the remote smoke test, rewritten for the rule: a restart from the desktop tile is the desktop's, sending from the phone takes it, typing or clicking into the tile takes it back, touching the phone takes it again. The desktop, workbench, screen, phone screen and design smoke tests pass.
- **Not tried:** a real phone and your Mac's tab together.

1.35.1 is the first fix taken from herdr's source code:

- **Your other computer comes back after sleep.** When this computer wakes, each linked computer connects again at once. Before, its tab could show stale channels for up to a minute, or stay disconnected until the next retry.
- **A dead link is noticed in 30 seconds, not 60.** Trace now pings linked computers and phones every 10 seconds instead of 25. 30 seconds still works with a computer on an older Trace.
- **A link that keeps dropping backs off.** Retries wait 2 seconds, doubling to 30, and start again from 2 seconds only after a connection has held for a minute. Before, any connection that worked for a moment put the wait back to 2 seconds, so a flapping link was retried every 2 seconds.
- **Tried:** the unit tests, including a new one where a linked computer, woken, drops its stream and has a new one within 1.5 seconds; the remote and screen smoke tests. The screen smoke test failed once on a pasted-keys check and passed twice after, with no change; it is not caused by this.
- **Not tried:** a real sleep and wake with your Mac linked.

1.35.0 starts Trace plugins (design: docs/plugins.md):

- **Trace plugins**, in Agent setup → Skills & plugins. A plugin is a folder with a trace-plugin.json manifest and its programs, in any language. **Link a folder** adds one after a system dialog shows every command it may run and what it may ask Trace to do. It runs as you and nobody reviews it, so add only ones you trust.
- **What a plugin can do:** add actions to the command menu (for the workspace, the channel you are in, or the repository on Changes); run commands when a channel needs you, ends its turn, fails, starts or stops, a task is ready for review, a worktree is made, or Trace starts; and call Trace back, through the `trace` helper or its local address, to list, read, message, wait for, start, stop and add channels, read and add tasks, and show notices. Each call needs the permission its manifest declares.
- **Turning a plugin off** stops its programs and its access to Trace at once. Each plugin shows its last runs and the end of their output; a failed run raises an alert.
- **Not yet:** plugin tiles (1.35.1), and installing from GitHub, updates and the list to browse (1.35.2).
- **Tried:** the unit tests (manifests read whole or refused with why; programs found only in the plugin's folder or on PATH, never through a batch file; linking only after the confirmation; actions and events run with what happened; a plugin turned off stops running; the API allows only declared permissions, and only its own secret address). The productivity smoke test links a sample plugin through Skills & plugins, runs its actions from the command menu (one lists channels through the API, one through the `trace` helper, one is refused a permission it did not declare), turns it off and on, and hears its channel.started event. The desktop, design, workbench, enterprise, table seats, remote and channel-tools smoke tests pass.

1.34.0 keeps your channels running when you close Trace's window:

- **Closing the window no longer stops your agents.** Trace hides to its icon in the system tray (the menu bar on a Mac), and channels, the phone, linked computers and alerts keep going. Click the icon, open Trace again, or click an alert to bring the window back. The icon's menu shows how many channels are running and has **Quit Trace**, which stops them as before (with Start channels again when Trace opens, they come back on their conversations next time). The first time, a notice says where Trace went. **Settings → Preferences → Keep running when the window is closed** turns it off.
- **Channels no longer shrink for a moment when another computer has this one's tab open.** Each tile on the other computer asks for its channel at the tile's size, and this computer applied it once its mouse and keyboard had been still for two minutes, so reading a long reply was enough; the next mouse move put the size back a second or two later. It now also waits until Trace's window is not in front, and a size applied while it was in the background goes back as soon as Trace is in front again. A phone's own "Fit to phone" works as before.
- **Next:** a background runner that keeps channels running even when Trace quits, crashes or updates, and plugins.
- **Tried:** the unit tests (another computer's size waits while Trace is in front, is drawn once it is not, and goes back when it is again), and the desktop smoke test: closing the window hides it while both channels keep running, and typing works when it is shown again. The remote, screen, design, workbench, productivity and enterprise smoke tests pass.
- **Not tried:** the tray icon and its menu by hand on Windows and a Mac (the smoke tests cannot click it).

1.33.2 closes the items left open by the herdr work:

- **Codex terminals say Done too.** Trace now asks Codex for its end-of-turn notice as well as its approval requests, and tells them apart by the approval requests' fixed wording ("Approval requested: …", "Approval requested by …", "Codex wants to edit …"). Only a reply that itself began with one of those would be taken for an approval. A Codex turn's end also reaches event hooks and the channel tools' wait.
- **Correction:** 1.32.1's notes said Gemini CLI terminals do not say Done. They do: Trace already read agy's own status (working, then idle or done) as the end of a turn.
- **Channel tools:** a message to a Round Table goes to the whole table, as one typed there does (before, its lead alone got it). Codex takes the three tools that only look (list, read, wait) without asking, so a Codex chat can use them; sending a message still asks, so a Codex chat still cannot send.
- **GitHub Actions** now run the Node.js 24 versions of checkout, setup-node, upload-artifact and download-artifact (each pinned to its exact commit). The changes in between were read first; none affects Trace's workflows.
- **Smaller:** the design tour waits for a diff before its Needs you picture, and for no notice at all where two can be drawn; one circular import between two Settings components is gone.
- **Tried:** the unit tests (Codex's approval wordings and other notices; which run leads a table); the real codex-cli 0.171.0 reading Trace's exact channel-tool settings; and the desktop smoke test, where a stand-in Codex ends its turn while you are in another channel and its tile says Done, not Needs you. The design, workbench, enterprise, table seats, remote, productivity and channel-tools smoke tests pass.
- **Not tried:** the design tour's changed waits. Seven of its scenes fail before reaching them, on main too (a tile's Restore grid control is not found after it is isolated), so the tour needs its own repair.

1.33.1 is the last idea from herdr for now, a careful version of its plugins:

- **Event hooks:** Settings → **Event hooks** runs a program of your own when a channel needs you, ends its turn, or fails, such as a script that sends a message to your phone. It is told which channel and why in environment variables (TRACE_CHANNEL, TRACE_CHANNEL_NAME, TRACE_MESSAGE, TRACE_FOLDER, TRACE_EVENT). Trace asks you to confirm the exact command in a system dialog before saving it. It runs without a shell and is stopped after 30 seconds; one hook runs at most once every 10 seconds for a channel. **Test** runs it once.
- **Your verification profiles are actions in the command menu:** *Run verification: name* opens Verification profiles and runs it there, after its usual confirmation.
- **Not done:** add-ons that draw their own panes or tiles, and installing add-ons from GitHub, as herdr's plugins do. Those need more design before Trace runs other people's code.
- **Tried:** the unit tests (a hook is saved only once confirmed and only with a program's full path; it runs with what happened in its environment, once per channel in ten seconds; Test and Delete), and the productivity smoke test: a hook added in Settings runs when the Codex channel asks for an approval, told CH2 and the request, and a profile runs from the command menu. The design, desktop and workbench smoke tests pass.

1.33.0 is the fourth idea from herdr, whose agents can start, prompt and wait for each other:

- **Agents can see and message other channels, if you turn it on.** Settings → Preferences → **Let agents see and message other channels**, off by default. Claude Code and Codex channels started afterwards get four tools: list this computer's channels, read another channel's last replies, send another channel a message, and wait for its turn to end (or an approval, or a stop). So one agent can hand work to another and pick up the result.
- **Limits:** a message is marked as coming from the other channel's agent, not from you. An agent cannot message its own channel, a stopped one, or one waiting for you to answer an approval. The CLI asks your permission for each tool as it does for any MCP tool, unless the channel runs at Full access. Turning the setting off stops the tools at once, even in running channels.
- **Not covered:** Gemini CLI channels (agy takes MCP servers only from its own global settings), and Codex chats, which have no prompt for the permission and so refuse the tools. A message to a Round Table reaches its lead only.
- **Tried:** the unit tests (the tools' rules: the caller's own channel, stopped and waiting channels, marked messages, waiting for a turn end, an approval or a stop, the secret address, turning off); a smoke test of the MCP server as a CLI starts it (Linux CI runs it with the memory server's); and the desktop smoke test, where the Codex channel's agent lists the channels and messages the Claude Code channel through Trace. The enterprise, remote, workbench, profiles and memory smoke tests pass.

1.32.2 is the third idea from herdr, whose most-used add-ons include reviewing an agent's diff and sending comments back:

- **Comment on a line of a diff in Changes and send the comments to the agent.** In Unified view, the button at the start of a line opens a comment on it. Comments stay under their lines while Changes is open. The bar above the diff sends them all as one message to an agent channel running in that repository, typed in as you would: each with its file, line and code. **Send to** picks the channel when there are several.
- **Tasks are sent the same way as before.** Sending a task and sending comments now share one piece of code.
- **Not done:** commenting in Split view (it shows comments; switch to Unified to add one). Comments are not saved when Trace closes.
- **Tried:** the unit tests (the message's wording; which channels are offered: running agents in the repository or a folder inside it, never a shell or another folder), and the desktop smoke test: a comment on a changed line, sent, arrives in the Claude Code channel working in that repository as one message, and is then cleared. The workbench, enterprise, design and table seats smoke tests pass.

1.32.1 is the second idea from herdr:

- **A channel says Done when its agent finishes while you are elsewhere.** The tile's badge and the status bar show **Done** in blue, and **Needs you** lists it last as *CHn finished its turn*, with **Open channel**. Clicking the tile or moving into its terminal clears it. A turn that ends while you are in that channel, with Trace in front, is not marked. Before, a running channel showed Working whether or not its agent was still busy.
- **Where it comes from:** Claude Code terminals (Claude Code's own end-of-turn hook), chat channels, and Round Tables (when the driver's reply ends; at a hierarchy table, the planner's approval already says so). **Not yet** Codex or Gemini CLI terminals: Codex's own end-of-turn notice carries the reply's first words rather than a fixed text, so Trace cannot yet tell it from an approval request.
- **Tried:** the unit tests (Done after a turn, a waiting approval still first; Needs you lists it last and not once the channel asks something or stops), and the desktop smoke test with a stand-in Claude Code that ends its turn the way Claude Code does: the tile and Needs you show Done while another channel has the keyboard, clicking into it clears it, and a turn watched to its end is not marked. The workbench, design, productivity, table seats and remote smoke tests pass.

1.32.0 starts on ideas from herdr, an open-source terminal tool for coding agents:

- **Channels running when Trace closes start again when it opens.** Each agent continues its saved conversation and each shell starts afresh; a Round Table's seats start too, so the table opens again. Before, every channel came back stopped until you pressed Start on each. A notice says how many were started. Channels you had stopped stay stopped, and so does an agent channel with no saved conversation, since starting it would begin a new one. The programs that were running inside the channels do not come back.
- **To turn it off:** Settings → Preferences → **Start channels again when Trace opens**. It is per computer and not synced.
- **Not covered:** reloading the window, and a start after Trace crashed or the computer lost power. Trace notes the channels as it quits, so neither of those starts any.
- **Tried:** the unit tests (the list is given once and then forgotten; a damaged one starts nothing), and the productivity smoke test (a running channel started again on its conversation after a restart, the others left stopped, the notice shown). The desktop smoke test turns the setting off and checks every channel comes back stopped. The enterprise, remote, profiles, models, workbench, table seats and design smoke tests pass.

1.31.7 finishes what was left of the review apart from rewriting the phone app:

- **A verification profile can be deleted.** **Delete** asks first; the profile's recorded results stay, since a task may name one as its evidence.
- **Settings no longer puts back an old Drive folder.** With other settings changed and not yet saved, choosing a Drive folder in Sync between computers (or a sync from another computer) changed the saved settings but not the form, so the next **Save preferences** wrote the old folder back. The form now takes in each change made elsewhere to a field you have not edited, and keeps the ones you have.
- **The phone's Screen has a Display picker**, when a Windows computer has more than one display: all of them side by side (as before, squeezed into a strip on a phone) or one at full size. It is remembered while the phone stays on Screen.
- **Actual size** on the phone's Screen shows the picture at its own size: drag to move around it, and a tap still clicks where it shows. Tap it again to fit the picture to the phone.
- **View only** on the phone's Screen lets you look without a stray tap clicking on the computer.
- **The Windows release candidate now runs the phone and screen smoke tests**: the phone app, Screen between computers, Trace's screen service and a phone's Screen. The last two ran nowhere in CI, and the first two only on Linux.
- **Not done:** pinch-to-zoom on the phone's Screen (Actual size and dragging do this job without throwing taps off); the phone's Usage, Tasks and History following the computer picked above the list; rewriting the phone app in React. These wait until you have tried 1.31.4 and 1.31.6 on a real phone.
- **Tried:** the unit tests (a deleted profile keeps its results; the form keeps edits and takes in other changes; the phone's display passed to the screen service and reported back), and the productivity, phone screen, screen, screen service and remote smoke tests, with new checks for Delete and for Actual size, View only and the Screen controls fitting the phone.
- **Not tried:** a computer with more than one display from a real phone.

1.31.6 is the phone app's second stage. Please try it on your phone with 1.31.4's fixes:

- **Back leaves a channel instead of the app.** Android's Back button and the iPhone's swipe from the edge closed the app from a channel or the screen. They now go back to the channel list, as the app's own Back does; on the list, Back still closes the app.
- **The chat's message box stays above an iPhone's keyboard.** The chat was as tall as the whole screen, which iOS keeps while its keyboard is open, so the box went under it. It now fits the part of the screen the keyboard leaves.
- **Usage, Tasks, History and Memory say which computer they show**, when the phone knows of more than one: the one it is connected to, whichever computer the channel list is showing. Picking another computer above the list does not change them; showing that computer's figures there is a larger change, not in this version.
- **Checked and not changed:** the review said a channel's header and tool bar ran past the edge of a small phone. They do not: at 320 px wide nothing runs over and the channel's name keeps its room. The remote smoke test now checks this.
- **Tried:** the remote smoke test (Back from a channel returns to the list; the channel screen at 320 px), the phone screen smoke test and the unit tests.
- **Not tried:** a real iPhone or Android phone (the keyboard above all), and a phone that knows of more than one computer.

1.31.5 finishes the review's Phase 2, apart from the Changes screen (1.31.3). Each item was checked in the code first:

- **AI coaching and Verification profiles are in the Insight menu.** The More tools page held only these two, one step further away. G then L, which opened it, is gone; G then O and G then V open them.
- **The command menu opens Tasks, AI coaching, Verification profiles and each linked computer**, which it did not list.
- **The "?" beside a heading can be pressed.** Its words open as a note under it, from the keyboard or a tap too, and Escape closes it. They were a tooltip only, out of reach of the keyboard, touch and screen readers.
- **Settings says when it holds changes not saved yet**, beside Save preferences, with **Discard** to put them back.
- **A verification profile can be edited.** **Edit** loads it into the editor, which then saves over it. Before, it could only be copied into a new one.
- **A saved prompt experiment shows its two prompts.**
- **Tasks:** the project folder can be cleared and typed again. Emptied, it put the channel's folder straight back.
- **Usage:** the "unpriced" count beside the estimated cost now counts the same records the cost is added up from; it counted Trace's own runs instead.
- **Tailwind:** its utility classes are left out. No component used them, and they brought in stray classes picked up from the code (.table, .fixed, .block, .blur and others). Its reset, which every screen is drawn on, stays.
- **Checked and not changed:** the review said a terminal with the keyboard swallows Ctrl+Shift+P. It does not in this version (tried in the workbench smoke test, which now keeps checking it).
- **Not done:** deleting a verification profile (Trace's host has no way to yet), and the review's larger Settings and Accounts reorganisation.
- **Tried:** the unit tests, and the design, productivity, workbench, desktop and remote smoke tests, with new checks for the Insight menu, a "?" opened and closed from the keyboard, Settings' unsaved changes and Discard, editing a verification profile, and Ctrl+Shift+P from a terminal.

1.31.4 is the first stage of the phone app's fixes. Each was checked in the code first; please try them on your phone:

- **A channel's buttons follow it.** On a terminal channel, Start, Stop and Restart stayed as they were first drawn, so a channel stopped or started from the computer still showed the old buttons. They now change with the channel.
- **Ask AI shows on this computer's own channels.** Live coaching offered Ask AI only for a channel with no computer name, and Trace names its own channels too, so the button never showed.
- **What the phone may do is known after a reconnect.** Opened while the computer could not be reached, the phone did not offer Start, Stop or + Channel until you left the list and came back. It now asks once it connects.
- **No zooming into the Round Table's menus on an iPhone.** Their 12 px text made iOS zoom the page when tapped. They are 16 px on the phone.
- **Dark menus and scroll bars** (the page now says it is dark), **a visible track on the usage meters**, and **an image's Close button clear of the notch**.
- **Tried:** the unit tests, and the remote smoke test in a phone-sized window, with a new check that stopping and starting a terminal channel from the phone changes its buttons (it fails with 1.31.3's code). The phone screen smoke test.
- **Not tried:** a real iPhone or Android phone, Ask AI on a real channel, and opening the app while the computer is off.
- **Next stages** (planned, not in this version): the iPhone keyboard covering the chat box, the channel header crowding on narrow phones, the Back gesture, and which computer the Usage, Tasks and History tabs show.

1.31.3 rebuilds Changes in the three columns you chose:

- **One file list, which also stages.** Each file has **+** (stage) or **−** (unstage) at its end, and each group has **Stage all** or **Unstage all**. **Filter files** narrows the list. Before, a second list of check boxes in the Delivery card did the staging, apart from the list beside the diff, and picking a staged and an unstaged file at once disabled both buttons.
- **Ship** (the Delivery card) now holds only **Commit**, **Push** and **Pull request**, each ticked once done. Steps 2 to 4 used to stay unticked whatever happened. Push says how many commits are left to push and is ticked once there are none. The commit message and the pull request's title and description clear once used.
- **The diff** can be shown **Split**, old and new side by side, and **Wrap** wraps long lines.
- **Tried:** the unit tests, and the productivity smoke test, which stages and unstages a file from the list, opens Split and checks that Push is ticked after a push. The desktop smoke test and screenshots at 1440 and 1100 px wide.
- **Not tried:** a real repository with an upstream, a branch behind its remote, and a pull request (the smoke test makes one only on macOS and Linux).

1.31.2 makes the chat and the Round Table easier to follow (the review's Phase 1):

- **Stop stays while you write the next message.** While an agent works, the Stop button used to give way to Send as soon as you typed. Both are now there. A message of images only can be sent too.
- **Latest:** scrolled up to read, one press goes back to the newest message, and new replies follow again.
- **Code blocks** in a reply show their language and a **Copy** button above them. Headings come in four sizes instead of one.
- **A hierarchy table can show a seat's own conversation**, as a discussion table could, with **Show** on its bar.
- **A folded hierarchy bar also counts the findings still open**, beside 1.31.1's challenge count.
- **The Round Table setup panel asks before replacing seats you changed** when you pick another table or kind. Before, the names, models and instructions you had typed were lost without a word. **Escape** on one of its questions now closes only that question, not the whole panel.
- **Not changed:** a second Approve plan button above the message box. Approve plan stays on the bar, also when it is folded, with the challenge count beside it, and the message box already says to write what to change.
- **Tried:** the unit tests, and the remote, table, design and desktop smoke tests, with new checks for Stop beside Send, code-block Copy, Show at a hierarchy table, the setup panel's question and Escape.
- **Not tried:** a real Claude Code or Codex chat, and the phone.

1.31.1 fixes nine more problems found in the review of the interface. Each was checked in the code first:

- **A channel that failed on another computer shows as Failed** on its tab, with why. It read as Idle.
- **Trace's shortcuts step aside in another computer's screen.** F1, Ctrl+Shift+F and Alt+1–8 were taken by Trace while you typed into the screen, and opening another page closed it. They now go to that computer, as do Ctrl+Shift+P and the G letters.
- **Pasting into the screen of a computer of the same kind.** Between two Windows PCs or two Macs, the paste key pasted what was on the other computer's own clipboard. It now hands this computer's text over first, as it already did between Windows and a Mac.
- **A folded hierarchy bar says how many challenges the plan has**, beside Approve plan. The tasks queued from Tasks also stay in view when it is folded; before, both were hidden until you opened it.
- **Higher contrast keeps a focused field's blue border, a field's error red, and an error's colour.** A rule meant to strengthen borders outweighed all three.
- **Compact density no longer adds padding** to the Changes and Files cards and the explorer, which are drawn edge to edge.
- **Accounts no longer says to install a CLI while it is still checking** whether it is installed.
- **Help no longer draws a Round Table's finding numbers (F1, F2) as keys.** F1 the key still is one.
- **A file opened from the command menu shows in the Files tree**, its folders opened to it.
- **Tried:** the unit tests, and the desktop, design, screen, remote, workbench, table and productivity smoke tests, with new checks: F1 in a remote screen (fails with 1.31.0's code), the contrast and density rules (fail with 1.31.0's stylesheet), the Files tree, the challenge count and the pasting rule for each pair of computers.
- **Not tried:** a real Mac viewing a Mac, a real Windows PC viewing another, and a real linked computer's failed channel.

1.31.0 retires the Workflow center. Its four tools now sit where you would look for them:

- **Failed runs** is part of **Session history** (a **Failed runs** button beside **View native CLI conversations**). **Open log** on a failed channel, or its notice, goes there, with that channel chosen. The command menu's **Recover a failed channel** does too.
- **Search** is a page of its own, in the **Insight** menu. **Ctrl+Shift+F** (Cmd+Shift+F on a Mac) and the command menu's **Search local workspace** open it. The command menu still finds files and memory notes as you type.
- **Project templates** is part of **Projects**, below opening, creating and cloning a project.
- **Export a support report** and **Release integrity** are part of **Settings → This app**.
- **Agent setup** no longer lists **Workflow center**. Nothing about the tools changed except where they are.
- **Tried:** the unit tests, and the productivity smoke test, which now reaches each tool in its new place (Open log, Ctrl+Shift+F, Projects, Settings); the desktop, design and workbench smoke tests; screenshots of the four places.

1.30.3 fixes six more problems found in the review of the interface, and one that 1.30.2 missed:

- **Codex's and Gemini CLI's commands are shown whole on their approval cards.** 1.30.2 said every command's card showed the whole command, but Codex and Gemini CLI name their commands Shell, which it did not cover: their cards cut the command at 120 characters. Codex's file-change approvals now also list the files with their folders.
- **A renamed Codex seat gets Codex's approval buttons.** At a Round Table the card chose its buttons by the seat's name, so a Codex seat named "Reviewer" was offered Claude's **Allow edits this run**. It now goes by the seat's agent.
- **Refresh changes refreshes the Delivery card.** In a Git repository, **Refresh changes** updated the file list and the diff but not the Delivery card, which kept the files it had read before; a step taken on it then failed as out of date. It now reads the card again, and clears an error that stayed on it after a check that worked.
- **The budget fields can be typed into.** **Warn at this share** turned the first digit of 75 into 50, and **Daily cost budget** turned the 0 of 0.5 into 0.01. Both are now kept to their ranges when you leave the field or save.
- **Enter sends on another computer's tab.** The chat there had no Enter-to-send and its box did not grow; both now work as on this computer. On a phone Enter stays a new line, as the Send button is beside it.
- **The folded hierarchy bar no longer measures the window on every keystroke.** It measured the layout each time anything in the channel was drawn, typing included. It now does so when the tile or the conversation is resized or the bar's content changes.
- **Releases:** the step that publishes a release after the Windows release candidate now waits up to two minutes for GitHub to list the candidate as passed. 1.30.2's release stopped because it asked 18 seconds after the candidate passed, before GitHub listed it, and had to be started by hand.
- **Searching CLI conversation history finds the agent's name** ("codex" finds Codex's conversations).
- **Tried:** the unit tests, and the desktop, remote, workbench, design and table smoke tests. The desktop smoke now checks the Delivery card after **Refresh changes**; it fails with 1.30.2's code. The table smoke now checks the hierarchy bar folds in a short window, stays folded while typing and unfolds with room.
- **Not tried:** real Codex and Gemini CLI approvals, a real linked computer's tab, and a phone.

1.30.2 makes four fixes found in a review of the interface:

- **One alert in the status bar.** **Needs you** and a second chip naming the first waiting channel both showed, with different lists: the chip also had other computers' channels, **Needs you** also had tasks. The chip is gone and **Needs you** lists everything, other computers' channels that wait or failed included (**Answer** opens that computer's tab). Hover the chip to see what it holds.
- **An approval shows what an edit changes.** Claude's card for **Edit**, **MultiEdit** or **Write** showed only the file's name. It now shows the text removed and added, or the new file's content, scrolled within the card when long. This is in the chat channels on the computer, the phone and a linked computer. Codex's file-change approvals still name only the files, as Codex sends no more. A command's tool card, opened, now shows the whole command; before, it showed only a line cut short.
- **Full access asks first.** Choosing **Full access** beside a chat's message box changed a running agent, and every seat at its Round Table, at once. It now asks once more and says what it allows; **Cancel** keeps the level in effect. Channel settings, where the level applies when the channel starts, are unchanged.
- **A message being written is no longer lost.** Text and images typed in a chat were dropped when its tile was maximised or restored, or another page was opened, because the chat was drawn anew. They are now kept for each channel until it is sent or the channel is removed. They are not kept when Trace closes.
- **Tried:** the unit tests, and the remote, workbench, design and desktop smoke tests, which now check each of the four in the built app with stand-in agents.
- **Not tried:** a real Claude Code edit approval, the phone on a real phone, and a real linked computer's alert in **Needs you**.

1.30.1 fixes a chat that kept saying an agent was working after it had finished:

- **"Claude Code is working" no longer stays on after Claude Code has finished.** A chat or a Round Table could show the three dots and "Claude Code is working" with nothing running, while the Round Table's bar said **Your turn**.
  - **Cause:** when a command Claude Code had left running in the background finished, Claude Code wrote a reply by itself to report on it. Trace showed that reply as being written, and then never heard that it had ended: the end of such a reply was set aside whole, so that a Round Table, a task or an automatic handoff would not take it for the end of a turn.
  - **Fix:** the conversation is now told when such a reply has ended, and closes it. Nothing else acts on it: a Round Table does not move on, no task is marked and no handoff is asked for. If a message of yours is waiting behind such a reply, the chat stays busy until your own reply has ended.
  - While an agent writes a reply nobody asked it for, a Round Table's bar now says who is working, not **Your turn**. You can still send a message; it waits as any message sent to a busy table does.
- **If you see it in 1.30.0:** it is only the line that is stuck. You can type and send as usual, and the line clears when the next reply ends.
- **Tried:** the unit tests, which replay the messages Claude Code sends in this order (a reply after a background command, a reply while one of yours is still owed, a late report from a subagent, an error and Stop), the build, and the desktop tests with stand-in CLIs for Round Table seats, the desktop and the phone.
- **Not tried:** a real Claude Code chat running a background command and reporting back. The cause was read from the code and from when it was seen, not reproduced. Also not tried: a phone or a linked computer on an older version (which leaves a message it does not know alone), a Mac and the installed version.

1.30.0 refines the look of the channels and the status bar, and counts each Gemini CLI channel by itself:

- **Channels look like windows of the app, not bare terminals.** A channel is a card. Its header, notices and footer are on the card, and the terminal or the conversation is a dark panel set into it. A channel that has not started, and a chat, no longer sit on terminal black. Errors and approval requests are rounded banners above the terminal.
- **A channel's controls have their own place.** Press **⋯** in a channel's header to open a row with Stop, Settings, Maximize and the rest, and press it again to close it. The row used to appear over the terminal's first lines whenever you pointed at the header, and covered output. Its facts are in plain words ("Running · Folder …"); hover over them for the process ID and the folder's whole path.
- **A footer you can read.** Each channel's footer shows its context and its tokens today as labelled values, with a meter where the CLI reports a window, and a small trace of terminal output at the right. A chat has no output trace.
- **A status bar of chips.** What you can press is drawn as a chip: each channel, today's total, each plan's limits, Needs you and alerts. A channel that needs you, failed or is near its limit tints its chip.
  - **Today** now opens Usage, as the plan limits do.
  - **Plan limits** have a small meter and their engine's mark. A named Claude account that one of your channels runs on is added once it is near its cap, and dimmed numbers with a warning mark tell you the last check failed.
  - "Host · local" and "No alerts" are gone, and the saved state is one word, **Saved**, with the sentence in its tooltip.
  - In a narrow window with eight channels, Needs you, an alert and a storage failure stay in view.
- **Gemini CLI is counted per channel.** A Round Table's bar read "Gemini CLI 0" however much the seat had worked. Trace read Gemini CLI's usage only into the day's total.
  - Each Gemini CLI channel and seat is now counted from the conversation it writes to: its tokens today show in the Round Table's bar, in the status bar and in its tile's footer, and its runs are listed on Usage with their cost.
  - Until a seat's first request has been recorded the bar shows **—**; 0 means a counted zero. The count moves in steps: Gemini CLI records a request when it ends, and Trace looks every two seconds.
  - Two Gemini CLI terminals started in the same folder are not told apart while they run, so each shows no count until it quits. Round Table seats are always told apart.
  - These records stay on this computer: another computer's Usage does not list them. Today's total is unchanged and counts each request once.
- **Smaller fixes:** Gemini CLI's messages at a Round Table have their colour and indent, and its share shows in Usage's "By engine" bar. Meter tracks are visible on cards. Long limit names on Usage no longer run into each other. A Round Table's bar keeps to two lines in a small window while the driver makes the changes.
- **Tried:** the unit tests, the build, and the desktop tests with stand-in CLIs (design, workbench, desktop, Round Table seats, paste, productivity, profiles, models and stability, remote), and every screen at 1440 × 900 and 1100 × 800, also with Higher contrast. For Gemini CLI, a copy of a real seat's conversation was counted: 34 requests and 525,509 new tokens, where 1.29.1 showed 0.
- **Not tried:** a real Gemini CLI seat in this version (the count rising as it works), a Gemini CLI terminal channel, a linked computer's tab, the phone app, a Mac and the installed version. Not seen on screen: Today's budget colours, a named account near its cap, and a failed limits check.

1.29.1 fixes Full access for a Gemini CLI seat at a Round Table:

- **Full access now reaches a Gemini CLI seat.** At a table set to Full access, a Gemini CLI seat still asked before every command.
  - **Cause:** the seat was created without the table's permission level, and a change of level on an open table passed it over. Both were mistakes in 1.28.0, which added the seat.
  - **Fix:** it takes the table's level like every other seat, when the table starts and when the level changes. At Full access Trace allows its commands at once. It still cannot change files: it reviews or plans.
- **Tried with the real Gemini CLI and Claude Code:** on a table set to Full access, the Gemini CLI seat ran a command and reported what it printed, with no approval card. The same run used 1.29.0's new discussion order with a Gemini CLI seat.
- **For a table that is already open:** set the permissions once more (to another level and back), or close and start the table again, so the seat takes the level.

1.29.0 changes how a discussion Round Table works, so the seats talk first and the driver acts on what was said:

- **Discuss first, then the driver makes the changes.** Your message goes to every seat to discuss: each says how it would handle it, and nobody changes files yet. Each then sees the others' answers and replies, for the number of rounds you set or until they all agree. Then the driver alone gets a turn to make the changes, with the whole discussion in view. The bar shows this as **making the changes**.
  - **What was wrong:** the driver was told to start work on your message at once, beside the other seats and before it had heard them. Nothing told it to act on the discussion afterwards, and it never saw the others' last replies.
  - While they discuss, every seat is read-only, the driver included; Trace declines an edit asked for then.
  - Stop, a failed turn, or a new message from you ends the discussion without the driver's turn.
  - With **Rounds** at 0 there is no discussion: the driver starts at once, as before.
- **A hierarchy table is unchanged.** It already works in order: plan, challenge, build, review, final review.
- **Tried with the real Claude Code and Codex:** a table of three discussed for two rounds with no file touched, then the driver wrote the file with a line from every seat. The check is `scripts/real-discussion-check.cjs`.
- **Not tried:** a Gemini CLI seat at the new flow, a table that agrees early with real agents, a Mac, a real phone and the installed version.

1.28.1 fixes viewing a Windows screen with **Also control apps running as administrator** on:

- **The screen can be viewed again with the administrator option on.** With it on, every viewer was refused with "could not capture its screen: Could not start video source", from a linked computer and from the phone.
  - **Cause:** the option ran the whole screen service as administrator, and Windows refuses a program like Trace its screen capture when it runs as administrator (Windows 11 24H2 and later).
  - **Fix:** the service now always captures with your own rights, and only a small part that presses the keys and moves the mouse runs as administrator. It uses the scheduled task you already approved, so updating asks no permission.
  - If that part is not running, the screen is still shared and everything but apps running as administrator is still controlled; Trace says so under **Share this screen**.
- **Checked on Windows 11:** with the option on, the service captured both displays and a key pressed by a viewer arrived through the new part. That run was without administrator rights (Windows' permission prompt was declined during testing), so pressing keys into an app that runs as administrator is not yet confirmed in this version. Please try it after updating: open **Screen** from the phone or another computer and type into an app running as administrator.
- After updating, open Trace once on the Windows computer: it replaces the old administrator service and starts both parts.

1.28.0 brings Gemini CLI to the Round Table and counts its usage (update every computer; the phone app reloads itself):

- **Gemini CLI seats at both Round Tables.** In the setup panel a seat's agent can now be **Gemini CLI**, with its model chosen by name from what Gemini CLI lists for your account.
  - A Gemini CLI seat reviews or plans. At a discussion table it reviews beside the seat that edits. At a hierarchy it can plan, challenge the plan, review and give the final review.
  - It cannot lead a table, be the seat that edits, or build. The panel does not offer those, and Trace declines any file change it asks for. A command it wants to run shows as an approval.
  - It is text only (no images), and has no shared memory or tasks.
- **Gemini CLI usage is counted.** Trace reads Gemini CLI's tokens from its own conversation files, for terminal channels and Round Table seats alike. They are in today's total, on the Usage screen (with a Gemini filter and its own colour in the chart) and on the phone, by the day they were used, back to the last 60 days.
  - A Gemini channel's tile still shows no count of its own.
  - Gemini CLI does not document those files. Trace's reading was checked against the numbers Gemini CLI itself reports; if a later Gemini CLI changes the files, the count can read low until Trace is updated.
- **Gemini prices are built in**, from Google's published prices, like Claude's and GPT's. On a subscription Gemini CLI is not billed by the token, so the cost shown is what the same use would cost through the API. Gemini 4 Argon's price doubles on December 1, 2026, as Google announced, and Trace follows that date.
- **Tried with the real Gemini CLI (1.5.14) and Claude Code:** a discussion table with Claude Code leading and Gemini CLI reviewing, and a hierarchy with Gemini CLI challenging the plan and reviewing the work, through to the planner's approval.
- **Not tried:** a Gemini CLI seat that plans or gives the final review, a table with Codex and Gemini together, a Mac, a real phone and the installed version.
- **The release steps** now wait for the Windows check in one job and then publish (1.27.0's second step had to be started by hand). This release is its first full run.

1.27.0 fixes the phone app's settings and Screen, usage that did not pass between computers, and model choices that had to be typed (update every computer and reload the phone app):

- **Channel settings on the phone.** A channel's header on the phone has a settings button (on a phone with **Can start and stop agents** on, for that computer's own channels). It changes the channel's name, its permissions (Ask, Allow edits, Full access), its model and, for Codex, its reasoning effort. Models are chosen by name. Permissions reach a running chat at once; the model is saved while the channel is stopped, as on the computer. The Claude account, folder and budgets are still changed on the computer.
- **Screen on the phone works again on Windows.** With **Also control apps running as administrator** on, the screen service kept running the old version after every update. It still answered, but could not capture the screen, so the phone (and other computers) only saw "The screen connection closed". Trace now replaces a service left from another version when it starts, and the service makes way by itself after an update.
- **The phone says why the screen cannot be opened**, instead of only that the connection closed.
- **Known problem, not fixed:** on the Windows computer this was found on, the screen service cannot capture the screen while **Also control apps running as administrator** is on ("Could not start video source"), also on the current version. With that setting off it captures. Turn it off under **Settings → Other computers → Share this screen** to use Screen until this is understood.
- **A phone left open no longer keeps a tile squeezed.** A phone showing a channel kept it at the phone's size until you typed in that very channel at the computer. Now the computer's size comes back as soon as you use the computer (keyboard or mouse, anywhere) once the phone has gone untouched for ten seconds. A phone you are typing or tapping on keeps its size, and touching the channel on the phone takes it again. Locking the phone gives the size back more reliably too.
- **Usage between computers: Trace says when computers sync through different Drive folders.** Two computers set to different folders of the same Drive (`My Drive` on one, `My Drive/Coding Hub` on another) each synced into a folder of their own, so usage, settings, rules and memory notes never passed between them, and nothing said so. **Settings → Sync between computers** now names the computers that sync elsewhere and has **Use the same folder** on the computer that should move.
- **Context after compacting.** After `/compact` (or Claude Code compacting by itself) a channel kept showing the old, full context until the agent next answered, so it read as near its limit and offered **Write handoff** right after you had compacted. Trace now reads the compaction from Claude Code's log and shows what was kept at once.
- **A handoff near the context limit, by itself.** When a Claude Code or Codex channel reaches 80% of its context window, Trace asks the agent to save a handoff with `write_handoff` as soon as its turn ends, once (and again only if the context fills up again after compacting). Before, the tile only offered **Write handoff**, for you to write one. It follows **automatic memory** in Settings, is not sent while the channel waits for an approval, and not to a Round Table, a terminal or Gemini CLI. The message shows in the channel like one you typed.
- **Less to do by hand.**
  - After the handoff is saved at 80% of the context, a terminal channel is compacted by Trace when that turn ends (chat channels are not).
  - Trace checks that **Share this screen** can really capture the screen when it starts, and tells you if it cannot, instead of you finding out from the phone.
  - A computer that syncs through a different Drive folder than your others moves to theirs by itself, tells you, and has **Move back** under Settings → Sync between computers.
  - The phone app reloads itself after its computer was updated, once nothing is open in it. From this version on, "reload the phone app" is no longer needed.
  - After one computer updates, it asks your other linked computers to update too. One with anything running is asked again later. This starts with the update after 1.27.0.
  - Round Table findings that could not be saved to memory are tried again every few minutes (they were already saved when a table closes).
  - Prices and Claude Code's model names are refreshed from the downloads page once a day, so a price change or a new model does not wait for a release.
- **Prices are built in.** Trace prices Claude and GPT models itself from Anthropic's and OpenAI's published prices, so cost estimates work without entering anything. A rate you entered yourself still comes first. Claude's cache writes are priced at the one-hour rate, which is what Claude Code uses. Estimates use the standard price for every request (very long prompts that a provider charges more for are not told apart).
- **Models are chosen by name.** A Claude Code channel's model is a list (Fable 5.2, Opus 5.5, Sonnet 5.5, Haiku 5.5, or Claude Code's default), and a Codex channel's is the list Codex gives for your account. **Another model…** still takes an exact ID.
- **Round Table setup: a seat's model list works.** A seat's model was a typed field whose suggestions showed nothing once it held a model, and it kept the other agent's model when you changed the seat from Claude Code to Codex or back. It is now a list of that agent's models by name; changing the agent starts from its default.
- **Gemini CLI:** its channels are in the phone's channel settings (permissions and the models Gemini CLI lists). Trace still cannot read Gemini CLI's token usage, so it has no counts or costs, and it still has no seat at a Round Table: both need work that is not in this version.
- **Tried:** the phone app in a test window on Windows, against the real screen service (picture, keys, taps) and the real size hand-back and settings; the unit tests. **Not tried:** a real phone, a Mac, and the installed version.

1.26.0 lets you choose who sits at a Round Table (update every computer and reload the phone app):

- **A setup panel for every Round Table.** **+ Channel → Round Table** and **Round Table (hierarchy)**, and the people button in a chat, now open a panel instead of starting at once. Press **Start Round Table** to get the table as it was before, or change it first.
- **Seats you choose.** Add and remove seats, and give each one its agent (Claude Code or Codex), its model, a name, and instructions of your own that Trace passes to that agent. Two Claude Code seats on different models, or three reviewers, are fine. Every seat is a running agent, so a table still counts toward the eight agents and terminals Trace runs at once.
- **Discussion table.** Two or more agents in any mix. One seat edits files and the others review, read-only; you choose which in the panel and can change it on the table's bar. Your message goes to every seat, and each then sees what the others answered.
- **Hierarchy table.** You decide who plans, who challenges the plan, who builds, who reviews and who gives the final review.
  - There is always one planner and one builder. The builder is the channel that shows the table; it is the only seat that edits files, and it only builds.
  - Add as many challengers and reviewers as you like. They take their step one after another, and a later one is shown what the earlier ones raised.
  - The challenger, the reviewer and the final reviewer can be left out. Without a final reviewer, a task is done when the review rounds end.
  - **Review rounds** (1 to 5) is on the table's bar. It was fixed at 2.
  - Any seat can be Claude Code or Codex: a Codex builder with a Claude Code reviewer works.
- **Your own tables.** **Save as preset** in the panel keeps a table under a name, to start again later. Trace's own two tables stay as they were. Presets are kept on this computer and are not synced to your others.
- **Seats on an open table.** **Seats** on the table's bar opens the same panel: rename seats, change their instructions and models, add or remove agents. Trace refuses while the agents are working, and at a hierarchy table seats are added, removed or given other steps only between tasks. A new model restarts that one agent, and its conversation is resumed.
- **Names, not agents, in the thread.** Messages are labelled with the seat's name. On Trace's own tables that reads "Claude Code" and "Codex" at a discussion table, and "Planner", "Builder" and "Reviewer" at a hierarchy (the model is on the table's bar).
- **Tables from before** open and work as they did. A chat can sit at only one Round Table at a time.
- **Phone and other computers** show any table and let you use it (messages, approvals from any seat). The phone still starts only the table of Claude Code with Codex, and seats are changed on the computer the table runs on.
- **Project templates** keep a table's seats with their names, instructions and steps.
- **The models field at a hierarchy table** moved into **Seats**.
- **Links in terminal channels open.** Hold Ctrl (Cmd on a Mac) and click a web address in a terminal channel's output, and it opens in your browser. Before, clicking a link there did nothing. A plain click still only selects or focuses, as before. Links in chat channels already opened.
- **Haiku for a read-only Claude Code seat:** type the full name, `claude-haiku-5-5`. Claude Code itself runs the short name `haiku` on Sonnet while a seat is read-only (its plan mode), so a reviewer or planner set to `haiku` works on Sonnet.
- **Tried with the real Claude Code and Codex:** a discussion of three with a named seat and its instructions, a model changed on the open table (the agent restarted and still knew the conversation), and a hierarchy with a Codex planner and final reviewer, a Claude Code builder and two reviewers in turn.
- **Not tried yet:** anything on a Mac, a real phone or another computer, and a table of eight seats.

1.25.1 stops the console window that flashed on Windows, and fixes what an audit of 1.25.0 found (update every computer and reload the phone app):

- **No console window from the usage check.** Since 1.25.0, with Gemini CLI installed, a console window flashed on Windows about every 20 minutes, over a full-screen game too. Trace's check of Gemini's plan limits made Gemini CLI start its own updater, and that updater opened the window. Trace's background questions to Gemini CLI no longer start its updater. Gemini CLI still updates itself when you use it in a channel, so starting a Gemini channel can still show the window once; that part is Gemini CLI's own.
- **No console window from a check's npm step.** A project check or a verification step that runs npm, pnpm or yarn kept a console window open on Windows for as long as it ran. It now runs with your installed Node.js.
- **A chat set back to Ask asks again.** A Claude chat channel started at **Ask**, raised to **Full access** and set back to **Ask** went on working without asking, while the window showed Ask.
- **A crafted repository cannot run its own program when Trace only reads it.** Trace switches off a repository's own Git filter programs before it reads the repository. A repository with a very long Git configuration (or a Git too slow to answer) slipped past that. Trace now refuses to run Git on it and says so.
- **Round Table.**
  - What a subagent wrote is no longer shown as the agent's own words or passed to the next seat.
  - A seat that started a subagent in the background is finished only when the subagent is, so its unfinished work no longer goes to the reviewer. **Stop** ends it at once.
  - A message or task sent while a seat's earlier turn was still ending now starts.
  - **Stop** while the lead writes its summary for a joining partner no longer starts the partner.
  - A long answer passed to the next seat keeps its end (the closing report), not its beginning.
  - At a hierarchy table, your own message starting with "[" shows in the thread.
- **Phone and other computers.**
  - **Remove** on a linked computer ends the screen session it has open on this Windows computer, within a few seconds.
  - A phone removed while one of your other computers was off loses its key there as soon as that computer is back.
  - A phone that reconnected keeps the channel at its size when its old connection is finally dropped, and a channel on another computer opens at the phone's size as a local one does.
  - On the phone, leaving **Screen** through an alert ends the screen session, and **Conversation** is no longer offered for Gemini channels, which have none.
  - A link code refused as "a different computer" no longer leaves an unused key on the other computer.
- **Plan limits** are read every five minutes as intended (it was every ten), each Claude account's check is three seconds quicker, and one account that cannot be checked no longer hides the others.
- **Checks.** A verification run or project check whose tool leaves a process running now ends; before, it stayed "running" and blocked updates and backups until Trace restarted.
- **Smaller fixes.**
  - A file dropped on a Windows Terminal channel is quoted so PowerShell takes its name as written.
  - A channel no longer stays **Failed** with no reason after you choose its folder.
  - On a Mac the hints for a channel's key say Cmd, and a Mac being updated from another computer starts no verification run or backup meanwhile.
  - A Gemini channel stopped before it wrote anything can no longer resume another Gemini conversation.
  - A damaged sync file is rewritten or named, where sync used to fail on it every time.
  - **Ask AI** through Codex no longer starts your Codex MCP servers.
- **Not tried yet:** anything on a Mac, a real phone or another computer, and the installed app (the console window was checked by running Gemini CLI as Trace does). The full list is in `docs/audit-2026-11-21.md`.

1.25.0 adds Gemini CLI as a third engine, and makes the middle Start button and tables in terminals work properly (update every computer and reload the phone app):

- **Gemini CLI channels.** **+ Channel → Gemini CLI**, on this computer, on another computer's tab and on the phone, runs Google's Gemini CLI (`agy`) in a terminal. Install it and sign in to it first; **Local engines** shows its version and whether it is signed in. Choose its model in the channel's settings, from the models your account can use (each name includes its effort, Low to XHigh), or leave it on Gemini CLI's default.
- **Its permissions mean the same as for the other agents.** **Ask** starts Gemini CLI in its Default mode for that channel, so it asks before edits and commands even when Gemini CLI itself is set to Auto (which asks nothing). **Allow edits** lets it edit files in the project without asking; **Full access** never asks.
- **Needs you, resume and history.** When Gemini CLI asks something (trust this folder, approve a command), its tile turns to **Needs you** with the question. When it ends, Trace keeps its conversation, so the next start continues it, and **Session history** lists your Gemini conversations to resume, here and on the phone. Its plan limits (the session and the week, and its other model groups on **Usage**) show in the status bar.
- **What a Gemini channel does not have:** chat, shared memory, tasks, a Round Table seat, image paste, and token usage per channel (Gemini CLI keeps no log Trace can read). Trace does not change Gemini CLI's own settings. A workspace saved by 1.19 with Gemini channels opens with them again; 1.20's hidden Gemini seat at a hierarchy table is still left out.
- **The middle Start button works with WebGL drawing on.** With **Enable terminal WebGL acceleration** on (**Settings → Preferences → Terminal**), the **Start** button and the folder button in the middle of a channel that had not started did nothing: the terminal's WebGL layer lay over them and took their clicks. The terminal's layers now stay inside the terminal.
- **Tables in terminals come out cleaner.** A table with ✅ or ❌ in its rows (Claude Code draws them often) left stray letters behind when it was redrawn: the terminal counted those characters one column wide, the CLI two. Terminals on the computer, the phone and other computers now count them as the CLIs do. Still off by one column: an emoji followed by an invisible style mark, such as ⚠️ or ✔️, so a row with one of those can still leave a stray letter.
- **Not tried yet:** Gemini CLI on a Mac, a Gemini channel from a real phone or another computer, an agy older than 1.5.12, and Gemini CLI signed out (what it reports then has not been seen, so Local engines says the sign-in is unknown). Checked on Windows with the unit tests, the desktop, design and phone smoke tests, and a real Gemini CLI channel in the built app (Ask asked, its questions turned the tile to Needs you, the conversation was kept and the next start continued it).

1.24.0 gives Trace a new look, calls every tile a channel, and changes how notices, the grid, the phone's terminal and a failed channel behave (update every computer and reload the phone app):

- **A new look ("Midnight").** Every screen and the phone app are redrawn: navy surfaces, cards and tiles with a visible edge, one form for buttons, badges, banners and empty states, and state shown as a dot and a word (Working, Idle, Needs you, Failed). Text is set in Inter, Plus Jakarta Sans and IBM Plex Mono. **Higher contrast** under **Settings → Display and keyboard** still strengthens every edge. The app icon is redrawn to match.
- **Pages regrouped, with less to read.** Settings has six sections and a row at the top to jump between them, and **Save preferences** stays in view while its fields are on screen. Long instructions are behind a closed **How this works**; sentences that say what is deleted, sent or shared stay visible. Every folder picker is **Choose folder**, and every way back to the workspace is **Back to channels**.
- **A tile is a "channel" everywhere,** in the window, on the phone and in messages from Trace: "Start channel", "Stop the channels using this Claude profile". "Session" is kept for the **Session history** page and its records, the CLI sessions counted on **Usage**, and a CLI's own session ("Allow for this session", session token limit). Messages say "folder" where they said "directory".
- **A notice appears only for a channel you cannot see.** A channel that needs you or has failed used to raise a notice even when its tile was in front of you, often on top of that tile. Now the notice appears only while the tile is off screen: on another page, on another computer's tab, behind a maximised channel, or scrolled out of view. On screen the tile says it itself, and the status bar and **Needs you** always do. **Answer**, and Alt+1 to Alt+8, now scroll the grid to the channel.
- **A notice never covers what you are typing.** Notices keep clear of a chat's message box and of the tile the keyboard is in; where there is no room they step aside until there is.
- **The grid has no empty quarter.** In the grid arrangement, a last row with fewer channels shares the full width: with three channels the third runs across the window. A workspace saved by an older version is widened once the first time it opens, if its tiles still stand as Trace arranged them. A layout you moved or resized is kept.
- **On the phone, a terminal channel opens readable.** It is drawn at the phone's size and your chosen text size at once, without **Fit to phone**. This redraws that channel's CLI at the phone's width on the computer too, also while you sit at it. The computer's size comes back when you type in that channel at the computer, leave the channel on the phone, lock the phone or switch apps, or press **Desktop size**, which the phone remembers until you press **Fit to phone**. A channel on another linked computer, reached through this one, still waits until that computer has been unused for two minutes.
- **Also on the phone:** terminal keys are at least 44 px wide, and a plan-limit check that failed is shown as an error instead of a grey line.
- **A failed channel says why in three lines.** The line under a failed channel's header no longer scrolls: it shows the error's first line and the lines of the CLI's last output most likely to be the cause, and **Show all** opens the rest. It offers a setup page only when the error names one (**Choose project**, **Apply shared rules**, **Account setup**); a plain exit code has **Retry** and **Open log**. Before, most failures offered **Account setup**.
- **Session history shows a failed run as failed.** A run that ended with an error was listed with a green "Completed"; it now shows its exit code in red, in the list and in the record.
- **Plan limits.** A check that failed is shown as an error on **Usage**; a fact, such as an account without limits, is shown as information.
- **Round Table in small tiles.** The Round Table bar takes at most two lines in a narrow tile, and the hierarchy bar folds to one line with a chevron that opens it; a message waiting to go stays in view.
- **Smaller changes.** A To do task has a labelled button to start it. **Changes** hides the Delivery card when the folder is not a Git repository, and calls unstaged files "Unstaged". **Workflow center → Recovery** no longer advises choosing a project folder for every CLI exit whose output mentions "cwd".
- **Known and left:** in the rows arrangement, a notice for a channel scrolled out of view can lie over the right end of the next tile's header until it is answered or dismissed. With three channels where the third is a chat, its lines run the full width of the window.
- **Not tried yet:** the installed app, anything on a Mac, a real phone, a real linked computer, a screen reader, and Usage with real numbers (the test data has none). Checked on Windows with the unit tests and eleven smoke tests (desktop, workbench, phone remote, screen sharing and seven more), and every screen was photographed at two window sizes and read.

1.23.0 takes memory sync off the path that could stop Trace for 1 to 3 seconds, counts the tokens of agents started by a workflow, and fixes what an audit of the whole app found (update every computer and reload the phone app):

- **Memory sync no longer holds the window.** With memory syncing to a Google Drive folder, Trace could stop responding (its window, its terminals and the phone) for 1 to 2 seconds the first time a project synced after a start, and for up to half a second each time a channel started or a session ended with a summary. Several of these close together added up to 1 to 3 seconds. Sync now runs in the background: notes whose two copies have the same size are not read, copies that differ only in line endings are compared once and remembered across restarts, and notes are copied a few at a time. A channel waits at most 1.5 seconds for other computers' notes when it starts. The stop was never caught while it happened, so this is the most likely cause, not a proven one.
- **Trace records when it stops responding.** A stop of a quarter of a second or more in Trace's main process or its window is recorded with its length, and **Settings → Running application → Application stability & crash diagnostics** lists them. For a stop in the main process the entry also names the job that was running or had just run, when Trace knows it.
- **Three shorter pauses are gone too.** Today's usage keeps its place between starts instead of reading the last 60 days of CLI logs again, a long chat no longer redraws its whole thread for each word of a reply, and a terminal that loses its graphics context goes on drawing at once.
- **Workflow agents' tokens are counted.** Agents started by a Claude Code workflow were left out of usage, today's total, cost and budget warnings. They now count, also toward a session token limit, which is reached sooner than before.
- **A price entered under a model's name is used.** A rate named "Claude Opus 5.5" now prices runs logged as `claude-opus-5-5`. Before, such a rate matched nothing.
- **Ctrl+R and Ctrl+W no longer stop every channel.** With the focus outside a terminal, Ctrl+R and Ctrl+Shift+R reloaded the window and Ctrl+W closed it, which stopped every running channel without asking.
- **Close asks before it stops a running channel.** A channel that is not running closes at once, as before.
- **A channel's hover controls have their own row** under the header, instead of being drawn across the header. While the row is shown it covers the top of the terminal.
- **Round Table.** Closing a Round Table with its channel's **Close** keeps its review findings. Images sent with feedback on a plan reach the builder. A template that holds a Round Table can be applied: it keeps the table's seats and drops its work.
- **Linked computers.** Another computer's chat thread is no longer emptied when a channel here changes, and a paste longer than 4,096 characters into its terminal arrives (it was dropped without a message).
- **Phone access off and on keeps the screen.** Turning phone access off and on again removed the address this computer's screen is opened through, until Trace restarted. It is kept now, and a computer that had lost it gets it back.
- **A computer you removed stays removed.** A computer removed under **Settings → Other computers** is now refused here if it tries to link itself again: it needs a code. Before, only Trace on the removed computer held back. Each automatic link is now shown with a banner in the window, and with a notification unless desktop notifications are off.
- **Backups.** A backup no longer fails once the usage database passes 16 MB, restoring one keeps this computer's identity, its phones and its linked computers, and a backup can be deleted.
- **Safer Git reads.** Looking at a repository no longer runs a filter program set by one of its submodules.
- **The clipboard.** Only Claude Code and Codex channels can write to your clipboard with an escape sequence (OSC 52). In a plain terminal channel, a copy that vim or tmux sends to the terminal that way, as tmux does and as vim does over SSH, no longer reaches the clipboard.
- **Also changed.** On a Mac the channel shortcut is ⌘1 to ⌘8, and Option with a digit types its character again. At a Round Table, an answer to a finding counts only with its verb in capitals (`FIXED`, `VERIFIED`), and a lower-case one is ignored; a line that starts with a keyword in capitals but cannot be read now raises a notice. Other computers see this computer's usage up to 5 minutes later. The window keeps running at full speed while minimized or covered.
- **Crash dumps.** On Windows, programs started from a channel no longer write their crashes into Trace's crash-dump folder, and old dumps are removed.
- **Still open:** shared rules are still written into `CLAUDE.md` and `AGENTS.md`, and a window that reloads or crashes still stops every channel.
- **Not tried yet:** the installed app, anything on a Mac, a real phone, and two computers over Tailscale; nobody has looked at the changed parts of the window. Checked with the unit tests and eleven smoke tests on Windows (desktop, workbench, phone remote, PTY, memory server and six more), and the memory sync's reading was timed against real Drive folders.

1.22.0 lets work go on at a hierarchy Round Table after its final review, and keeps tasks from Tasks apart from what you type (update every computer and reload the phone app):

- **A follow-up after the final review goes back to the planner.** Once a hierarchy table has reached its final review, what you write goes to the planner, who plans again from where the work stands; Codex challenges that plan and you approve it before the builder starts. A message waiting when the planner approves starts as the next task.
- **Tasks from Tasks wait their turn.** A task sent from Tasks while the table works is never merged with what you type and never joins the current task: it waits, listed on the bar, and starts once the task before it is approved, one per approval.
- **Waiting tasks can be dropped.** Each waiting task has its own **Drop it**, which puts it back in **To do**; so does closing the table, for every task still waiting. A task renamed while its table works is still matched, and still marked finished on approval.
- **A plan you sent back is not lost.** A revision you asked for survives **Stop** and a restart, and an empty answer from the planner loses neither the plan before it nor what you asked.
- **The bar says where a waiting message will go:** with the next step, or to the planner.
- **The hierarchy reviewer runs `gpt-6.1-sol`.** A reviewer saved on `gpt-6-astra`, or with no model, starts on `gpt-6.1-sol`; another model chosen under **Models** stays.
- **GPU crashes leave more behind.** With a GPU process crash, Trace now also records each window's state. The black window seen on 15 November was not reproduced (a new check crashed the GPU process 16 times and the window painted 15 times; the one failure is unexplained), so its cause is not known.
- **The desktop and PTY smoke tests run on a Windows development computer again.**
- **Not tried yet:** a real task at a hierarchy table in the installed app, **Drop it** from a phone, and anything on a Mac. Checked with the unit tests and the desktop, PTY, phone remote and GPU-crash smoke tests on Windows.

1.21.3 stops Trace freezing for a few seconds every 30 seconds, and the phone app says which computer it can't reach (update every computer and reload the phone app):

- **No more freeze every 30 seconds.** With memory syncing to a Google Drive folder, Trace could stop responding for 2 to 5 seconds every 30 seconds: its window, its terminals and the phone. One note whose two copies had the same content but different bytes (other line endings) made every sync read every note of that project from Drive. Trace now reads only the notes that differ, remembers the ones it has compared, and lists the Drive folder in the background.
- **Still one pause after starting.** While such a note exists, the first sync after Trace starts compares that project once, which can take a few seconds.
- **The phone app says which computer it is waiting for.** The app on your phone's home screen belongs to the computer it was added from, and opens from a saved copy even when that computer is off. It used to say only "reconnecting…". It now names that computer and its address, and says whether the computer can't be reached or is on with Trace closed. To use another computer, open that computer's phone address in the browser and add the app again from there.
- **Not tried yet:** the installed app on Windows or a Mac, and a real phone. Checked with the unit tests, the phone remote smoke test, the sync against a real Drive folder, and the phone message in a desktop browser. The desktop smoke test fails on the development computer at its Skills & plugins step, with and without these changes.

1.21.2 stops a console window from flashing up every few minutes on Windows (update every computer; the phone app needs no reload):

- **No more stray console windows.** Trace checks each Claude account's plan limits every few minutes by running Claude Code's `/usage`. Each check also started every MCP server from the person's Claude Code plugins (through `npx` and `uvx`), and on Windows a Python server started by `uvx` opened a visible console window. The check now starts no MCP servers (`--strict-mcp-config`); it never needed them.
- **Lighter checks everywhere.** The same change means a plan-limits check no longer starts those servers on a Mac either.

1.21.1 makes updating a Mac from another computer work again (update every computer; the phone app needs no reload):

- **A Mac on 1.21.0 can be updated again.** On 1.21.0, updating a Mac from another computer stopped with "the feed lists no checksum": it looked only for a Mac update zip, which unsigned releases did not publish. Every release now publishes the zips with their checksums. A Mac on 1.21.0 gets 1.21.1 by updating from another computer as before, or by installing the disk image from the downloads page by hand.
- **Checked before it installs.** From 1.21.1, a Mac updated from another computer installs the release's disk image, after checking it against its published checksum.
- **Not tried yet:** the update on a real Mac.

1.21.0 removes Gemini, has Codex challenge the plan, and makes stopping and restarting a Round Table dependable (update every computer and reload the phone app):

- **Gemini channels and the Gemini seat are removed.** + Channel no longer offers Gemini (on the computer, another computer's tab or the phone), Local engines no longer looks for Gemini CLI (`agy`), and the hierarchy Round Table seats three agents again.
- **Saved Gemini channels are dropped on load.** A workspace or project template saved by 1.19 or 1.20 still opens: its Gemini channels and a hierarchy table's hidden Gemini seat are removed, and a notice says so. A table saved at Gemini's review or comparison comes back stopped at Codex's review.
- **Codex challenges the plan.** At a hierarchy table, once per task, the Codex reviewer challenges the planner's plan before you see it (`CHALLENGE` lines or `NO CHALLENGES`), and the planner answers each and writes the plan again. This works in any folder, Git or not. **Continue without the challenge** shows you the plan when the challenge stopped.
- **Stop and restart a Round Table without it going wrong.** An agent still busy with a turn from before a reopen is stopped, and that old turn no longer ends the new step. A message you send between two steps, or just before **Stop**, is kept and goes with the next step instead of starting a new task or being dropped. A table seated again after a restart no longer asks for a "joining" summary. A table that will not open again says why, and a builder restarted after the workspace folder changed starts in its table's folder.
- **Tasks finish the right task.** With two tasks on one channel, a `TASK COMPLETE` goes to the task the agent was answering: never to a newer task waiting at a Round Table or typed while the agent was busy. A hierarchy verdict moves only the task its plan was for. A quick `TASK BLOCKED:` from a chat now shows in Needs you, and a task can no longer be sent into a terminal that is waiting for an approval.
- **Review findings are read more carefully.** Only `FINDING` and `CHALLENGE` in capitals count, so a sentence like "Finding: high quality work" is no longer a finding. A full findings record makes room by dropping verified findings, or stops and says so, instead of passing a review as clean.
- **Updates are safer.** A Mac updated from another computer installs only a newer version, and only after checking the download against the published checksum. Signed Windows builds name their publisher, so installed copies check who signed each update. The release workflows use pinned versions of GitHub's actions.
- **Phones and linked computers.** The phone can open another computer's screen directly when its own computer is off, a linked computer's Round Table shows as one on the phone, and a linked computer with long chats no longer reconnects every two seconds.
- **Quieter, steadier desktop.** One old log Windows will not delete no longer turns local storage off, a failing desktop notification can no longer leave a stopped channel showing as running, Drive memory sync reads nothing when both sides already match, verification checks can start Electron apps, a channel's token count includes a hierarchy table's planner, and chat channels no longer keep a hidden terminal.
- **Memory and rules.** A project with 5,000 notes moves its oldest handoff to an archive folder instead of refusing new notes (open items and decisions are never moved). Clearing shared rules gives `CLAUDE.md` and `AGENTS.md` back as they were, and removes one Trace created.
- **Not tried yet:** a real task at a hierarchy table in the installed app, the Mac update from another computer on a real Mac, and a phone. Checked with the unit tests and the desktop and remote smoke tests on Windows.

1.20.0 seats Gemini at the hierarchy Round Table and stops Full access from asking there (update every computer and reload the phone app):

- **Gemini joins the hierarchy Round Table.** When Gemini CLI (`agy`) is installed, a hierarchy table seats it as a fourth, hidden, read-only agent. Once per task it challenges the planner's plan before you see it (the planner answers each challenge and rewrites the plan; the bar lists them at Approve), reviews the build before Codex without seeing Codex's findings, then compares the two reviews (agree, dispute, or duplicate). Codex alone checks the fixes, and the planner still gives the final review. It always runs Gemini 4 Argon (High) and stops if agy does not confirm it. Without agy, or with no room for a fourth agent, the table opens with three and says why.
- **Gemini changing files stops the table.** Gemini CLI writes files without asking even in plan mode (seen with agy 1.5.6), so Trace compares the project's files before and after each Gemini step and stops the table if they changed. **Continue** runs the step again; **Continue without Gemini** passes it over.
- **Full access no longer asks at a Round Table.** The planner (Fable), the reviewers and Gemini ran in a read-only mode that asked before every command, even at Full access. At Full access their commands now run without asking; their file edits are still declined.
- **The table's Permissions control sets the planner too.** It changed only the builder and Codex, so the planner kept asking at Full access, or went on running commands unasked after a switch back to Ask.
- **Not tried yet:** a whole task at a table with a real Gemini seat in the app, a phone or another computer following such a table, and a Mac. Computers on 1.19.0 following this computer's table show Gemini's steps without their names and do not show Gemini's messages. Going back to 1.19.0 on a computer whose saved workspace holds a Gemini seat: 1.19.0 cannot read that workspace ("Saved workspace settings could not be read"; the data is kept, and it saves nothing for that launch).

1.19.0 adds Gemini CLI channels and puts + Channel in a new order (update every computer and reload the phone app):

- **Gemini CLI channels.** **+ Channel → Gemini**, on the computer, on another computer's tab and on the phone, adds a channel that runs Google's Gemini CLI (`agy`) in a terminal. It always uses Gemini 4 Argon (High), the highest model on your subscription, and its **Permissions** setting works as for the other agents. Install agy and sign in to it first; Local engines shows whether Trace found it. A Gemini channel is the CLI in a terminal: it has no chat, usage tracking, shared memory, tasks or Round Table seat, and phones and other computers list it as a terminal. Update every computer: one with an older Trace cannot add a Gemini channel.
- **+ Channel in a new order.** It now lists Terminal, Claude Code, Codex and Gemini, then Round Table and Round Table (hierarchy), on the computer, on another computer's tab and on the phone (without the Round Tables there). Codex CLI and Gemini CLI are called Codex and Gemini in the menu.
- **Not tried yet:** a Gemini channel from a real phone, and a Gemini channel on a Mac. It was tried on Windows.

1.18.0 makes screen sharing steadier, lets you see and control a Windows computer from the phone, and tightens the hierarchy Round Table and shared memory (update every computer and reload the phone app):

- **No more Claude chat and Codex chat in + Channel.** On the computer, + Channel offers Claude Code, Codex CLI, a terminal and the two Round Tables; on the phone, Claude Code, Codex CLI and a terminal. Chats you already have keep working, and a Round Table still leads with a Claude chat.
- **Your handoffs come before automatic summaries.** At launch, notes someone wrote (a handoff, a review record) are listed first, and at most two of Trace's automatic session summaries follow in the space left. Before, summaries counted the same as handoffs and could push them out.
- **Fewer empty summaries.** A session that changed no files, made no commits and ended on a short message (under 200 characters, such as "AGREE") no longer writes a summary. The hidden agents at a Round Table (a discussion table's partner, a hierarchy table's planner and reviewer) write none of their own; the channel you see still writes one.
- **A review must end with findings or NO FINDINGS.** At a hierarchy table, a Codex reply with neither (empty, or a question) used to count as a clean review and go straight to the final review. Now the table stops at the review and says so; **Continue** runs the review again. A second-round reply that only verifies fixes (`VERIFIED F1`) still moves on.
- **The planner writes its plan in the chat.** Its brief now says Trace runs it in Claude's plan mode, so it writes the whole plan in its reply instead of a plan file, and does not try to leave plan mode (Trace declines that).
- **The hierarchy reviewer has a model of its own.** Codex at a hierarchy table now runs `gpt-6-astra` by default instead of whatever Codex's own settings say, and **Models** on the bar can change it, as for the planner and builder.
- **A step that fails inside Trace says why.** The table stops with "Trace could not finish this step (…). Continue tries it again." instead of stopping without a reason.
- **Screen sharing recovers by itself.** A linked computer's screen that drops connects again on its own (**Reconnecting…**), up to three times, before it shows **Disconnected** and waits for **Reconnect**.
- **A shared Windows screen no longer freezes without a word.** When its capture failed or stopped, the last picture stayed up and nothing more was sent; now the session ends and the viewer reconnects. Plugging in or removing a display, or changing resolution or scaling, does the same, so the picture and clicks match the new layout.
- **The first clicks and keys on a shared Windows screen go through at once.** The helper that presses them starts when you connect, not on your first click.
- **Copied text keeps every character.** Between Trace's viewer and a shared Windows screen, curly quotes, long dashes and emoji no longer turn into "?".
- **No more strip that never updates.** When the picture of a shared Windows screen was not a multiple of 64 pixels wide (common with two displays of different sizes), changes reaching its right-hand edge were never sent.
- **Less lag on a slow link.** A shared Windows screen keeps at most two pictures on their way to the viewer, so a slow connection shows fewer, newer pictures instead of falling further and further behind.
- **Sharper text.** Once the shared screen has been still for a moment, the parts sent quickly while it changed are sent again at high quality.
- **One display at a time.** With several displays, **Display** on the screen's bar shows one of them on its own at full size, or all of them again.
- **Viewing a Mac while Trace is open on it now works.** Trace on that Mac answered the screen request as a refusal ("…refused to share its screen"), so Screen Sharing was never tried.
- **A phone dropping its connection while its screen opened could crash Trace.** It is now handled.
- **A Mac's sign-in form stays up.** When a screen reconnected by itself and the Mac then closed the connection while you were typing its password, Trace tried again and the form disappeared. It now stops, says the Mac closed the connection while waiting for the sign-in, and waits for **Reconnect**.
- **When Windows does not say which display a capture is,** the shared screen now shows the main display at its full resolution, and clicks land on it rather than being spread across every display.
- **Long pastes are shortened instead of ending the session.** Trace's screen service takes up to 1 MB of text at a time; the viewer pastes the first part and says so.
- **The screen service starts again by itself** after an error, and Trace, while open, starts it again if it has stopped.
- **See and control a Windows computer from the phone.** **Screen** in the phone app now works on a Windows computer that shares its screen, for a phone with **Can start and stop agents** turned on (Settings → Phone access; off by default). There is no extra password, and turning the setting off closes the phone's screen at once. The computer shows the phone's name by the clock while it watches. Reload the phone app.
- **Control apps running as administrator.** **Also control apps running as administrator**, under Settings → Other computers → Share this screen, runs the screen service as administrator. Windows asks permission once, and an administrator account is needed. Windows prompts and the lock screen still cannot be controlled. **Know the cost before turning it on:** the service then runs as administrator at every sign-in without asking, from a folder your account can change, so any program running as you could use it to get administrator rights without Windows asking; and anyone viewing the screen controls apps running as administrator.

1.17.1 shows which model is at work at a hierarchy Round Table, fixes several ways a hierarchy table could go wrong, and keeps backups out of your projects (update every computer):

- **See who is working.** A hierarchy table's bar lists its three seats (the planner, the builder and Codex), each with what it is doing now and its tokens today, and each step names its model: "Fable 5.2 writing the plan…", "Opus 5.5 building…". The planner's messages have their own colour (lime), so they no longer look like the builder's.
- **Your reply goes on with the task.** When the table stops or needs you, what you write continues the same task: it goes with the step when it continues, or to the builder as changes that the planner then reviews again. Before, it replaced the task, so "go ahead" became the whole task. A new task starts once the table is idle or done, or when you send one from Tasks.
- **Continue after Stop waits for the agent to stop.** Pressing Continue right after Stop could let the stopped turn move the table on, to the review while the builder was still working. The bar now says **Stopping…** until the agent has stopped, then offers Continue.
- **A planner or reviewer that stops no longer leaves the builder working alone.** The table refuses messages and tasks instead of sending them to the builder unplanned and unreviewed, and offers **Reopen**, which starts that agent again and picks the work up at its step.
- **"Each channel must have exactly one grid tile" is fixed** after closing a Round Table opened from the phone, or one whose agent took a while to stop.
- **Findings are kept.** A closed table's findings that could not be saved to shared memory stay with the channel through a restart.
- **Restart and Close from the phone** wait for a hierarchy table's planner too.
- **A task from Tasks reaches a hierarchy table's steps cleanly.** Its "end with TASK COMPLETE" instruction is left out, since the planner's APPROVED decides, so it can no longer hide APPROVED or PLAN READY.
- **Backups stay out of your projects.** When Trace changes `CLAUDE.md`, `AGENTS.md`, `.mcp.json`, Codex's `config.toml` or `.claude.json`, it now keeps the earlier version in its own data folder (`~/.coding-hub/config-backups`, the newest 20 per file) instead of a `.coding-hub-backup-…` file beside it. Backup files already in your projects are left alone; you can delete them.

1.17.0 brings a hierarchy Round Table, work you can trust is finished, checks that say what they tested, and memory that keeps track (update every computer and reload the phone app):

- **A task is done when the agent says so.** Every task asks the agent to end with `TASK COMPLETE`, or `TASK BLOCKED:` and what it needs. Only `TASK COMPLETE`, as the reply's last line and after that send of the task, moves a task to Ready for review; `TASK BLOCKED` keeps it in **Working** as waiting for you, and a turn that ends any other way (a question, say) keeps it there marked "not confirmed done". A channel that stops or fails, or a chat turn that ends in an error, marks the task too, with **Send again**. A quiet Codex terminal is checked the same way from its transcript.
- **Checks say which files they tested.** A verification run records the files it ran on (by content) and whether they changed while it ran. Verification and task cards say whether a pass still holds, the files changed since, or Trace can't tell.
- **Everything about a task in one place.** Each task card has **Everything about this task**: what was asked, channel, folder, branch and commit, changed files, the check, Round Table findings and the pull request opened from it. **Tasks** is in the top bar now.
- **A task in its own worktree.** **New worktree…** on a To do task makes a branch and folder from the last commit, applies your shared rules there, adds a Claude or Codex chat and sends the task. Dependencies are not installed for you.
- **Tasks reach both agents at a Round Table**, and a task shows only its own evidence: the findings reported while it was the channel's task, and the pull request you chose it for (**For task** in Changes → Delivery).
- **Needs you, on the computer and the phone.** A status bar cell, and the top of the phone's channel list, list everything waiting for you: approvals (with the request and how long it has waited), failed channels, and tasks that stopped, went quiet or are ready for review, each with its next step.
- **After a restart.** One notice says which tasks were cut short. A Round Table keeps its findings, and a message that was waiting for the agents is kept, with its images up to a size limit, until you choose **Send now** or **Drop it**. Closing a table saves its whole review record, and each finding not yet verified as an open item, in shared memory; if that fails, the table stays open.
- **A hierarchy Round Table.** **+ Channel → Round Table (hierarchy)** gives a task to three agents in fixed steps: Fable 5.2 writes the plan, you approve it (or say what to change), Opus 5.5 builds it, Codex reviews, Opus fixes (up to two review rounds), and Fable gives the final review. The task is done only when Fable says APPROVED; CHANGES NEEDED goes back to the Fix step (Opus fixes, Codex reviews again, Fable reviews again), up to twice, before the table asks you. Only Opus edits files. The bar shows each step, **Approve plan**, **Stop** and **Continue**, and both Claude models, which you can change. It runs three agents, so it counts as three of the eight channels. The Round Table where both agents discuss is still there.
- **Round Table findings.** The reviewer reports problems as findings (F1, F2, …); the driver answers each FIXED or DECLINED and the reviewer checks it VERIFIED or REOPENED. The table bar lists them with their evidence and the files they were reviewed on; a finding from a turn during which files changed says so. The next round waits until the record is written.
- **Shared memory keeps track.**
  - **Pinned decisions** stay in front of every session until retired, and **open items** (to-dos) until resolved. Both come first at launch; the Shared memory screen lists them with **Retire** and **Resolve**.
  - Agents can search notes, revise one, and name the commits a handoff made: Trace says whether each is pushed, as of the last fetch.
  - Codex chats and Round Table reviewers can use shared memory (Codex refused its tools there).
  - A channel's settings choose its **Shared memory project**; a channel in your home folder gets a warning, since everything started there would share one set of notes.
  - Notes written by later versions of Trace are kept rather than skipped.

1.16.4 gives Trace a new logo (update every computer and reload the phone app):

- **New logo: the amber key.** The app icon, the logo in the top bar and the phone's logo are now an amber keycap with a bold T cut out of it, sitting on a darker amber edge. It replaces the cyan ring. The small icons in the Windows taskbar and title bar have their own drawing, with a heavier T, so the T stays clear at 16 and 32 pixels.

1.16.3 fixes saving with a Round Table, lets agents work without asking for every edit, and fills the context gauge for Claude (update every computer and reload the phone app):

- **Saving works with a Round Table.** With a Round Table open, Trace showed "Each session must have exactly one grid tile" and "Storage needs attention", and saved nothing: the second agent has no tile of its own, and the save still expected one. It now saves, and tables saved by 1.16.0 and 1.16.1 still load.
- **Permissions for every channel.** Each Claude and Codex channel has **Permissions**: **Ask** (the CLI's own settings), **Allow edits** (edits files without asking; Codex also runs commands in the project) or **Full access** (never asks; shown in orange). The default is now **Allow edits**, including for channels you already have. A chat changes it from beside the message box, even mid-conversation; a terminal channel takes it from its settings when it starts. At a Round Table it applies to both agents, and the reviewer still stays read-only. Phones and other computers can't change it.
- **Writing to a Round Table no longer stops the agents.** A message sent while they work waits until both finish their turn, then goes next. Several messages go together. **Stop** still stops them. The driver also no longer asks whether to go ahead with what you already asked for.
- **The context gauge fills for Claude.** Claude Code channels now show how much of the context window is in use, from the window size Claude itself reports (1M for current models). Chats and Round Tables get it with each reply. Terminal channels get it through a status line Trace adds, which shows nothing; if you have a status line of your own, Trace leaves it alone and that channel shows only the token count.
- **A Round Table is labelled and counted as one.** Its channel says **Round Table**, and its token count includes both agents. On the phone it's listed as a Round Table, and a chat or Round Table opened from an alert now shows its conversation instead of an empty terminal.
- **Claude in Chrome.** A Claude channel's settings have **Claude in Chrome**, which starts Claude with the Claude in Chrome extension so it can use your Chrome and its sign-ins. The extension must be installed and connected.
- **One logo everywhere.** The app icon, the logo in the top bar and the phone's logo are the same mark: one bold cyan ring with crosshairs and an amber centre.
- **Token counts when Trace is opened from Claude.** When Trace was opened from inside a Claude Code session, its Claude Code terminals saved no transcript, so they showed no tokens. Trace now starts them without that session's setting.

1.16.2 keeps Claude Code channels on the conversation you're actually in, and puts a Round Table in one tile (update every computer):

- **Channels follow /clear and /resume.** When you start a new conversation (`/clear`) or switch to another (`/resume`) inside a Claude Code channel, Trace now follows it. **Conversation**, restarts and usage all use the conversation you're in. Before, they stayed on the one the channel first opened, so a restart could take you back days. Needs Claude Code 2.1.319 or later. Codex channels don't follow yet.
- **A Round Table is one tile.** The second agent runs in the background instead of taking its own channel. The table bar shows its state, and **Show Codex** / **Show Claude** switches the tile to its side of the conversation. Its approval requests still appear in the tile. Closing the table stops it, and tables you already have become one tile when Trace starts. It still counts toward the eight channels, because it is a running agent.

1.16.1 finishes the new look and makes the Round Table easy to find (update every computer and reload the phone app):

- **Round Table from + Channel.** **+ Channel → Round Table** starts a Claude chat and seats Codex beside it, Claude driving first. Before, it was only reachable from the message box of a running chat channel. In the thread, each agent's messages carry its seat and whether it is driving or reviewing.
- **Flight Deck on every screen.** Page titles, section labels, buttons, Agent setup, Usage, Help, the start screen and the status bar now all follow the new design, not just the channels.
- **Channels read like instruments.** The header shows the channel number with its agent; a footer shows the context gauge, today's tokens and output speed. The channel you're working in gets the corner brackets.
- **New app icon.** Trace's icon on Windows, macOS and the phone is the new reticle.
- **A shorter + Channel menu.** The descriptions under each choice are gone.

1.16.0 brings a new look, the Round Table, and a much more capable phone app (update every computer and reload the phone app):

- **A new look.** Trace has a new design, "Flight Deck": dark slate with a faint grid, Claude in amber and Codex in cyan, square frames, and the Chakra Petch typeface for the interface. Corner brackets mark the channel you are in and any channel that needs you, and only a channel waiting for you glows. Context shows as a segmented gauge. The phone app uses the same design.
- **Round Table.** Bring Codex into a Claude chat, or Claude into a Codex chat, with the people button beside the message box. Both agents answer you, then each sees the other's answer and replies, for up to two rounds (you choose up to five), stopping early when both agree. One drives and edits files; the other reviews and stays read-only, and **Swap** changes who. The conversation shows as one thread, each agent in its own colour, with their tokens today. A Round Table comes back after a restart, and works on the phone and on your other computers' tabs.
- **The phone does much more.**
  - Chat channels are a real chat on the phone, with approvals, photos and Stop, instead of "use the computer".
  - New tabs: **Usage** (today's tokens and cost, budget and plan limits), **Tasks**, **History** and **More** (memory handoffs).
  - With **Can start and stop agents** turned on for that phone (Settings → Phone access, off by default), it can start, stop, restart and add channels, move tasks, resume conversations and open a Round Table. Removing a phone still locks it out at once.
- **Chats on your other computers.** Another computer's tab now shows its chat channels in full, and you can write to them and answer their approvals from here.
- **The Design workspace is gone.** It was hard to use and nothing put designs in it. Designs and notes you saved are left on disk; Claude Design is in Claude itself (claude.ai).

1.15.4 fixes several problems with accounts, usage, sync, linked computers and shared memory:

- **Default channels use your own Claude login.** When Trace was started from a terminal with an API key or login token exported (for example a work token), Default channels and the usage card quietly used that account. Trace now drops inherited keys and tokens for the default sign-in, as it already did for named profiles. A `CLAUDE_CONFIG_DIR` you set is still respected. The usage card names the account Default is signed in as.
- **Usage checks no longer start a dozen CLIs at once.** Checking plan limits ran every Claude profile's check at the same time, which slowed the computer and could make checks time out. They now run two at a time.
- **New programs work without restarting Trace (Windows).** A CLI or tool installed while Trace was open (Node.js, winget, an npm with its own folder, a PATH change in System Properties) wasn't found until Trace restarted. New channels now pick up Windows' current PATH.
- **Token counts include what Claude writes to its cache.** Claude reports input it caches apart from other input, and Trace left it out, so a turn that sent 40,766 new tokens could show 766. Counts, today's total, Usage and budgets now include it. Cache re-reads are still not counted. Session token limits are reached sooner than before.
- **Prices match dated model names.** A rate entered for `claude-opus-5-5` now also prices runs logged as `claude-opus-5-5-20261101`, and case no longer matters. Context-size variants such as `[1m]` still need their own row.
- **Sync says why a Drive folder can't be used.** A Mac started with the Windows folder `G:\My Drive\Coding Hub` and never synced, without saying so. On a Mac there's now no default folder, and Memory and **Settings → Sync between computers** say when the folder isn't chosen, isn't a full path on this computer, or is missing. **Sync between computers** also warns when a computer on your tailnet never appears in this sync folder, which usually means the two use different Drive folders.
- **A removed link offers a code.** When another computer removed this one, Trace showed an error but kept the dead link, and you had to **Unlink** before you could enter a code. The link is now dropped, the row says "Removed on <name>", and the code box is right there. Trace doesn't link it again on its own, since the removal there was on purpose.
- **Shared memory problems are easier to spot and fix.**
  - When a project's own memory entry uses a different key or notes folder from Trace's automatic memory, **Memory** shows it and offers **Use automatic key**. That only changes Trace's own entry, and only when you click.
  - An entry Trace didn't install, which turns automatic memory tools off for that folder, is now explained.
  - Installing memory into a subfolder of a repository is refused, because CLIs only read project settings from the top folder.
  - Shortly after Trace starts, memory entries left pointing at a program that no longer exists are fixed in every folder you've run agents in, so CLIs started from other terminals work again.

1.15.3 fixes saving with a single channel, copying on Windows, and Changes outside Git:

- **One channel saves again.** With only one channel open, Trace showed "Too small: expected array to have >=2 items" and couldn't save your channels or install updates. Since 1.15.0 you can close channels down to one, but the save still required two. It now accepts one. To install this update from 1.15.0 to 1.15.2 with one channel open, open a second channel first (**+ Channel**); you can close it afterwards.
- **Ctrl+C copies on Windows.** In a channel on this computer, Ctrl+C with text selected sent the CLI an interrupt instead of copying, while channels from your other computers copied. It now copies and clears the selection, as Windows Terminal does; with nothing selected, Ctrl+C still interrupts. Claude Code's full-screen view copies as you finish dragging, as before.
- **Changes outside Git says so.** For a folder that isn't a Git repository, **Delivery** showed "The command failed or timed out" and stayed on "Reading the repository…". It now says the folder isn't a Git repository.

1.15.2 shows every screen of a Windows computer (update the Windows computer):

- **All displays, not just the main one.** Viewing a Windows computer from another computer showed only its main display. **Screen** now shows every display side by side, arranged as in Windows' display settings, and clicks and drags land on whichever display you point at. One display is sent as before (up to 1920×1200); several share up to 3840 wide, so two ordinary monitors stay full size. The viewer fits the whole picture in its window, so with two displays each one shows at about half the size; make the window wide or full screen.

1.15.1 fixes seeing and controlling a Windows computer's screen from another computer (update both computers):

- **No more "Screen sharing is off" when it isn't.** When the Windows computer took a while to start sharing its screen, the other computer gave up after 10 seconds and said sharing was off. It now waits up to 30 seconds, and if the screen still hasn't started, it says so and offers **Reconnect**.
- **A stuck screen no longer leaves you waiting.** If the Windows computer can't start capturing its screen within 20 seconds, it stops trying and says why. Turning **Share this screen** off and on there starts it fresh.
- **Says when a Windows computer is locked.** Windows takes no keys or clicks from other programs at its lock screen, so typing did nothing with no explanation. **Screen** now says the computer is locked and that it has to be unlocked there, and names the setting that keeps it from locking while you're away. This needs Trace open on the Windows computer.

1.15.0 coaches your prompts as you send them, keeps today's token counts through restarts, allows a single channel, and opens Windows terminals as administrator:

- **Live coaching.** Trace checks each prompt you send in a Claude Code or Codex channel and shows up to two tips under that channel, for example when an error has no message or a task has no way to tell it worked. The checks run on your computer and use none of your plan. **Ask AI** has Claude Haiku review that prompt in a few seconds, with advice and a rewrite you can copy; that uses a little of your Claude plan. Every prompt is also listed under **AI coaching → Live coaching**, where you can save it as an example or turn live coaching off.
- **Today's tokens hold through restarts.** Each channel's `tok` shows its tokens today, and keeps counting when the channel or Trace restarts. **Σ today** now reads Claude Code's and Codex's own logs, so it also counts what you did outside Trace or while it was closed.
- **Resumed conversations no longer count twice.** When a channel resumed a conversation that had used subagents (the Task tool), Trace counted those subagents' usage again, so a channel could show far more than it used. Usage history is corrected too.
- **Usage counts the day it happened.** The Usage screen's totals and chart now come from the same logs as **Σ today**, by the day each reply was written (the last 60 days), so they match the status bar and include what you did outside Trace. The table still lists Trace's sessions.
- **Alerts from your other computers.** When a channel on another computer waits for you or fails, Trace shows a notification while it isn't in front (click it to open that computer's tab), and the status bar lists it.
- **Update another computer from here.** **Update** on another computer's tab installs the latest Trace there and restarts it. On a Mac that can't update itself, Trace checks that the new version starts and answers, and puts the old one back if it doesn't. Both computers need 1.15 for this, so the Mac needs one last install by hand.
- **Coaching everywhere.** Tips also show under another computer's channels and on your phone. **Ask AI** uses Codex when Claude Code isn't installed, and its usage now counts in your totals.
- **Notifications for this computer's channels.** A channel here that waits for you or fails now notifies you too, while Trace isn't in front.
- **Daily budget and limit warnings.** Set a daily token or dollar budget under **Settings → Alerts and daily budget**. Trace warns you at 80% (or the share you choose) and when it's used up, and does the same for Claude's and Codex's session and weekly limits.
- **A coaching week in review.** Coached prompts are kept for 30 days, and the Coaching page sums up the last 7: how often a prompt had no way to check it worked, no error text, and so on, and what would help most. **Clear coached prompts** forgets them.
- **Older usage, by the right day.** Claude runs recorded before this version are dated reply by reply from Claude Code's own logs, so a run that went past midnight counts on both days.
- **Tasks that run themselves.** **Task** on a channel gives it a job, and optionally the files it may change. **Save and send** types it into the agent. The task moves to Working, then to Ready for review when the agent finishes, with the files it changed, and you mark it done; you can also drag cards between columns. Trace warns you, on the task and under the channel, when an agent changes files outside its task or the same files as another task. The screen is now just **Tasks**, in plain words, with a how-to.
- **Smaller fixes.** History loads without pausing the window. A chat approval that Claude withdraws now closes. A channel that fails to start no longer leaves its setup behind. Removing a worktree deletes its branch when that branch's work is already merged. Sent images under a channel can be removed one by one, or all at once with **Clear**.
- **One channel is enough.** You can close channels until only one is left. Before, Trace always kept two.
- **Terminals as administrator on Windows.** Terminal channels open PowerShell as administrator through Windows' own sudo, and Windows asks for approval each time one starts. Turn sudo on once in Windows Settings → System → Advanced → **Enable sudo**, and set it to **Inline**. Until then, terminals open normally and say how to turn it on.

1.14.0 lets you read whole conversations, see your Mac's screen from your phone, and close and arrange another computer's channels (update both computers and reload the phone app):

- **Conversation.** Claude Code and Codex channels have **Conversation**, which shows the channel's whole conversation, including what was said before restarts. It works on the computer itself, on another computer's tab and on the phone.
- **Screen on your phone.** **Screen** above the channel list shows your Mac's screen and lets you control it: tap to click, drag to move, type in the field under it. It uses the Mac's own Screen Sharing and asks for your Mac's user name and password. A locked Mac still shows black.
- **Close another computer's channels.** **Close** on a channel in another computer's tab stops it and removes it there, after you confirm.
- **Arrange another computer's channels.** Drag another computer's channels by their grip and resize them by their corner. The arrangement is kept on this computer only; that computer's own layout doesn't change.
- **Locked Mac, said plainly.** The Screen note now says that with only Screen Sharing on, a locked Mac takes no keys from Trace, so unlock it at the Mac.

1.13.3 keeps Claude Code channels' conversations across restarts, and says when a Mac is locked (update both computers):

- **Claude Code channels keep their conversation again.** When Trace was opened or updated by a Claude session (for example, asking the Claude app to update Trace), every Claude Code channel acted as part of that session and stopped saving its conversation; a restart then resumed from before it. Trace now starts Claude Code without that session's settings. Quit and reopen Trace once after updating.
- **Locked Mac, always noticed.** Trace on a Mac now asks macOS whether the screen is locked. Before, a Trace that started or updated while the Mac was already locked said the Mac was unlocked, so the PC showed a black screen without saying why. With only Screen Sharing turned on, macOS 26 takes no keys from Trace at its lock screen, so unlock the Mac there.

1.13.2 lets you unlock a Mac whose Trace cannot say it is locked (update the PC):

- **Unlock, always there.** A Mac's lock screen shows black to Trace: macOS shows it only to Apple's own viewer. When Trace on the Mac is closed or older than 1.13.1, so it cannot say it is locked, **Unlock** in the Screen bar opens the password field. **Wake and unlock** wakes the Mac, types your password at its lock screen and presses Return.

1.13.1 says when your Mac is locked, and unlocks it from your PC (update both computers):

- **Locked Mac, said plainly.** A Mac's screen goes black to Trace while the Mac is locked. Trace now says the Mac is locked instead, and asks for its password.
- **Wake and unlock from the PC.** **Wake and unlock** wakes the Mac, types your password at its lock screen and presses Return, then shows the desktop. **Use saved password** uses the password you saved for Screen. Trace on the Mac must be open for it to say it is locked.

1.13.0 finds your other computers on Tailscale and links them without a code (update both computers):

- **Your computers find each other on Tailscale.** Every computer signed in to your Tailscale account with Trace open appears under **Settings → Other computers** within a minute. This works even when their Drive sync folders differ.
- **No link code between your own computers.** Two computers on the same Tailscale account link by themselves, and each gets its own tab. Tailscale confirms who is connecting, so phones, devices shared from someone else's account, tagged devices and the internet still need a code.
- **You decide.** **Link my computers automatically** (on by default) turns it off. A computer you unlink stays unlinked until you link it again with a code.

1.12.1 pastes screenshots into your other computer's channels, and makes controlling your PC's screen more responsive (update both computers):

- **Paste images into another computer's channels.** A screenshot pasted into a Claude Code or Codex channel on your other computer now reaches it, from the PC to the Mac and the other way round: Ctrl+V on Windows, ⌘V or Ctrl+V on a Mac. Claude Code there attaches it as if you had pasted it on that computer. It replaces what was on that computer's clipboard.

- **Changes arrive as they happen.** The PC sends each change to the screen as soon as it happens instead of waiting to be asked for every frame, so a change takes one trip across the network instead of two. It captures 30 frames a second instead of 15, and when the connection is busy it sends the newest picture rather than queuing old ones.
- **A dot shows where your mouse is at once.** The PC's own cursor follows a moment later.

1.12.0 lets your computers see and control each other's screens:

- **Screen on another computer's tab.** **Screen** shows that computer's screen and gives you its mouse and keyboard. It uses the Mac's own Screen Sharing, not Trace, so it still works when Trace on the Mac has closed (to reopen it, for example). Turn it on once on the Mac: **System Settings → General → Sharing → Screen Sharing**. It connects only over Tailscale, to computers you have linked.
- **Sign in once.** Sign in with your Mac user name and password. Trace can save them on this computer, encrypted by Windows or macOS; **Forget password** removes them.
- **Mac shortcuts from a PC.** **Ctrl as ⌘** (on by default on Windows) sends Ctrl as Command, so Ctrl+C and Ctrl+V copy and paste on the Mac. Ctrl+V first sends the text you copied on the PC, and text you copy on the Mac lands on the PC's clipboard. **View only** watches without sending anything.
- **Your Windows PC from your Mac, even with Trace closed.** Windows has no built-in screen sharing, so Trace brings its own; there is nothing else to install. On the PC, turn on **Settings → Other computers → Share this screen**. A small Trace service then starts whenever you sign in to Windows and runs whether Trace is open or not. On the Mac, **Screen** on the PC's tab opens it, with no password: the link between your computers signs it in. **⌘ as Ctrl** makes ⌘C and ⌘V copy and paste on Windows. While someone is watching, a Trace icon by the clock says who, with **Disconnect**. The PC must be on, awake and unlocked.

Also in 1.11.9: copy and paste in another computer's channels, and **+ Channel** adds channels on that computer. Also in 1.11.8: another computer's channels fill their tiles, and every Claude Code channel shows which account it runs on. Also in 1.11.7: the phone fills its screen with the channel. Also in 1.11.6: on the phone, Claude Code's scroll-to-end button works, press and hold selects text, every key fits on screen, and a linked computer's channel keeps your phone's size. Also in 1.11.5: the Trace icon, and linked computers' channels at their full size. Also in 1.11.4: a round of fixes from an audit of the whole app. Pasting images on Windows; scrolling, copying and sizing on the phone; safer Git reads; usage that includes Claude Code subagents; fixes for chat channels, linked computers, sync, updates and startup. Also in 1.11.3: approval alerts clear when Claude moves on, and Claude channels show how much context is in use. Also in 1.11.2: memory keeps working in projects where it was installed before the rename. Also in 1.11.1: chat channels keep their conversation, the phone reconnects by itself, security fixes for linked computers, and more accurate usage. Also in 1.11.0: Trace installs as Trace, scrolling and typing on your phone, and copying several lines from Claude Code. In 1.10.x: chat channels with images, plan limits, no lag while agents work, and copying that keeps sentences whole.

## Install

- **Windows:** download `Trace-<version>-Windows-x64-Setup.exe` and run it. Windows may warn about an unrecognized app because the installer is not code-signed yet: choose **More info → Run anyway**.
- **Mac:** download the `.dmg` for your Mac (Apple menu → About This Mac shows Chip: Apple = arm64, Intel = x64), open it and drag the app to Applications.

Your settings, history, rules and memory stay in `~/.coding-hub` and carry over between versions.
