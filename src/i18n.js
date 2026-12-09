'use strict';
// ALL user-facing strings live here (one object, English now; add `es` later).
// The browser gets the same object via GET /i18n.js (window.I18N).

const en = {
  // ---------- server: SMS / push ----------
  sms_login_code: 'Pentex Frontline code: {code}. Expires in 10 min. Do not share it.',
  sms_post: "Buddy's: {title} {link}",
  sms_help: "Buddy's Pentex Frontline: work messages for Buddy's Home Furnishings staff. Msg freq varies. Msg&data rates may apply. Reply STOP to opt out. Help: ask your store manager.",
  sms_stop: "You're unsubscribed from Buddy's work texts. Reply START to resubscribe.",
  sms_start: "You're resubscribed to Buddy's work texts. Reply STOP to opt out, HELP for help.",
  push_new_message: 'New message from {name}',
  notif_story_used: 'Your story was used on camera!',
  notif_story_used_body: 'Tom used your {category} story in the Monday video. Thank you!',
  notif_approval_waiting: '{n} message(s) waiting for your approval',
  consent_default:
    "By tapping I Agree, you agree to receive recurring work texts and app notifications from Pentex, LLC dba Buddy's Home Furnishings " +
    'at the mobile number on file, including weekly videos, store updates and reminders. Consent is not a condition of employment. ' +
    'Msg frequency varies. Msg & data rates may apply. Reply STOP to cancel, HELP for help. ' +
    '[DRAFT - wording must be confirmed by counsel before go-live.]',
  default_tip_store: 'a top-10 store',

  // ---------- labels shared by server + client ----------
  tier: { top10: 'Top 10', most_improved: 'Most improved', middle: 'Middle', bottom10: 'Bottom 10' },
  metric: {
    past_due: 'Past due', charge_offs: 'Charge-offs', new_agreements: 'New agreements', idle_inventory: 'Idle inventory',
  },
  post_type: {
    monday_video: 'Monday Video', thursday_tip: 'Thursday Tip', wednesday_pulse: 'Wednesday Pulse', friday_wins: 'Friday Wins',
    saturday_rally: 'Saturday Rally', announcement: 'Announcement', note_to_manager: 'Note to Manager',
  },
  role: { staff: 'Store staff', manager: 'Store manager', rm: 'Regional manager', exec: 'Executive', admin: 'Admin' },
  story_cat: { customer: 'Customer story', team: 'Team story', own: "Tom's own story", quote: 'Quote / principle' },
  video_kind: { monday: 'Monday video', thursday: 'Thursday tip', clip: 'Playbook clip', other: 'Other' },

  // ---------- automations (defaults; editable in Admin > Automations) ----------
  auto: {
    bottom10_alert: {
      name: 'Bottom-10 alert', when: 'Mon 8:00 AM',
      desc: 'Private alert to the store manager + RM: red metric, playbook, clip, RM booking link.',
      title: 'Focus this week: {red_metric}',
      body: "{first_name}, this week {store} needs to move {red_metric}. Here's the one-page playbook: {playbook_link}\nWatch the 90-second clip: {clip_link}\nBook your call with your RM: {booking_link}\nYou've got this. Let's go.",
      sms: "{first_name}, focus this week for {store}: {red_metric}. Playbook + clip + book your RM call: {playbook_link}",
    },
    day7_progress: {
      name: 'Day-7 recheck: nice progress', when: 'Mon 8:15 AM',
      desc: "If last week's bottom-10 red metric moved, a 'Nice progress' note from Tom.",
      title: 'Nice progress, {store}',
      body: '{first_name}, I saw {red_metric} move at {store} this week. Nice progress. Keep it going. - Tom',
      sms: '{first_name}, nice progress on {red_metric} at {store}. Keep it going. - Tom',
    },
    day7_visit: {
      name: 'Day-7 recheck: RM visit', when: 'Mon 8:15 AM',
      desc: "If the red metric didn't move, alert the RM to schedule a store visit.",
      title: 'Visit needed: {store}',
      body: "{first_name}, {store}'s {red_metric} didn't move in the last week. Please schedule a store visit this week.",
      sms: "{first_name}, {store}'s {red_metric} didn't move. Please schedule a visit this week.",
    },
    week3_escalation: {
      name: 'Week-3 escalation', when: 'Mon 8:30 AM',
      desc: '3 weeks in the bottom 10 with no improvement: alert Tom to call the manager; store enters the 90-day plan.',
      title: 'Call needed: {store}',
      body: '{store} has been in the bottom 10 for 3 weeks with no improvement on {red_metric}. Please call {manager_name}. The store is now flagged for the 90-day turnaround plan.',
      sms: '{store}: 3 weeks bottom 10, no change on {red_metric}. Please call {manager_name}.',
    },
    middle_nudge: {
      name: 'Middle-store nudge', when: 'Wed 12:00 PM',
      desc: "\"You're X agreements from the top 10\" to middle stores, with a tip from a top store.",
      title: "You're {gap} agreements from the top 10",
      body: "{store}, you're {gap} net agreements from the top 10. {top_store} got there by calling every 1-7 day past-due customer by noon Monday. You can do it this week.",
      sms: "{store}: you're {gap} agreements from the top 10. See how {top_store} got there: {link}",
    },
    midweek_pulse: {
      name: 'Midweek pulse', when: 'Wed 12:00 PM',
      desc: 'To every store: own 15+ day past-due % vs 6% target, streak, leaderboard. Stores over 6% two weeks running go on the RM Thursday call list.',
      title: 'Midweek pulse: {store}',
      body: "Collections check for {store}: 15+ day past due is {pastdue_pct}% (target {target}%). {status} Weeks at target: {streak}.\nWork your 15+ day accounts before Saturday (the list is in the POS).\n\nTop 10 this week: {leaderboard}",
      sms: '{store} midweek: 15+ day past due {pastdue_pct}% vs {target}% target. Streak: {streak} wks. {link}',
    },
    call_list: {
      name: 'Thursday call list (to RMs)', when: 'Wed 12:00 PM',
      desc: 'Stores over 6% past due two weeks running, sent privately to their RM.',
      title: 'Thursday call list',
      body: '{first_name}, these stores were over {target}% 15+ day past due two weeks running. Please call them Thursday:\n{stores}',
      sms: '{first_name}, Thursday call list: {stores}',
    },
    friday_wins: {
      name: 'Friday Wins', when: 'Fri 3:00 PM',
      desc: 'Shoutouts plus a push for Saturday. Needs approval by default.',
      title: 'Friday Wins',
      body: "Shoutout to this week's top 10: {top10}.\nMost improved: {most_improved}. Climbing gets noticed!\nLet's finish strong on Saturday. - Tom",
      sms: "Friday Wins: top stores {top10}. Most improved: {most_improved}. Finish strong Saturday! {link}",
    },
    saturday_rally: {
      name: 'Saturday rally', when: 'Sat 9:30 AM',
      desc: 'A one-line rally text to all store staff.',
      title: 'Saturday rally',
      body: "{first_name}, it's Saturday. Biggest day of the week. Greet every guest, call every past-due, and finish strong! - Tom",
      sms: "{first_name}, it's Saturday - greet every guest and finish strong! - Tom",
    },
    personal_notes: {
      name: 'Personal notes (drafts for Tom)', when: 'Mon 6:00 AM',
      desc: 'Drafts a personal note to every top-10 and most-improved manager. Always lands in the approval queue.',
      title: 'A note from Tom',
      body: '{first_name}, {store} finished {tier_label} last week (rank {rank}). Thank you for leading your team. That kind of work gets noticed. - Tom',
      sms: '{first_name}, a personal note from Tom is waiting for you: {link}',
    },
    view_rate_report: {
      name: 'View-rate report', when: 'Fri 9:00 AM',
      desc: "Who watched Monday's video, by store, to Tom and the RMs.",
      title: 'View-rate report: {video_title}',
      body: '{first_name}, Monday video view rate: {rate}% ({completed} of {people} people), huddle played in {huddles} of {stores} stores.\nLowest: {lowest}\nFull report: {link}',
      sms: 'View rate this week: {rate}%. Huddle played {huddles}/{stores}. {link}',
    },
    tier_import: {
      name: 'Tier file import', when: 'Mon 5:30 AM',
      desc: 'Pulls the weekly tier file from Domo (DOMO_TIER_DATASET_ID) or the saved CSV URL before the Monday automations.',
      title: '', body: '', sms: '',
    },
  },
};

module.exports = { en };
