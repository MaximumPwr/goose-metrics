// Everything here is meant to be edited. Change a number, save, publish.
// Phones pick up the change the second time the app is opened.
// This file is public on GitHub: never put the web app URL or key in it.
window.GOOSE_CONFIG = {
  pupName: 'Goose',
  people: ['Max', 'Kara'],

  // Order here is the order of the log buttons. The keys are what's written to
  // the Sheet's "type" column, so don't rename one after you've used it.
  // A new line (e.g. meds: { label: 'Meds', emoji: '💊' }) adds a button.
  types: {
    pee: { label: 'Pee', emoji: '💧' },
    poop: { label: 'Poop', emoji: '💩' },
    meal: { label: 'Meal', emoji: '🍖' },
    sleep_start: { label: 'Asleep', emoji: '😴' },
    wake: { label: 'Woke up', emoji: '☀️' },
    walk: { label: 'Walk', emoji: '🦮' },
    play: { label: 'Play', emoji: '🎾' },
    training: { label: 'Training', emoji: '🎓' },
    weight: { label: 'Weight', emoji: '⚖️' },
  },

  // Minutes since the last event before a card turns amber, then red.
  // Use null to switch a warning off.
  thresholds: {
    pee: { amber: 90, red: 150 },
    poop: { amber: 8 * 60, red: 14 * 60 },
    meal: { amber: 5 * 60, red: 7 * 60 }, // ignored once today's meals are all logged
    activity: { amber: 3 * 60, red: 5 * 60 }, // walk, play or training
    awake: { amber: 60, red: 90 }, // young puppies get wild when overtired
  },

  mealsPerDay: 3,

  // One-tap choices in the logging sheet.
  mealAmounts: ['1/4 cup', '1/2 cup', '3/4 cup', '1 cup'],
  durations: [5, 10, 15, 30],
  skills: ['Sit', 'Name', 'Come', 'Leave it', 'Crate', 'Leash'],

  // How many days of history the phone downloads (weights are always all-time).
  historyDays: 14,
};
