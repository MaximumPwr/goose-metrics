// Everything here is meant to be edited. Change a number, save, publish.
// Phones pick up the change the second time the app is opened.
// This file is public on GitHub: never put the web app URL or key in it.
window.GOOSE_CONFIG = {
  pupName: 'Goose',
  birthday: '2026-09-22',
  people: ['Max', 'Kara'],

  // Order here is the order of the buttons in the ＋ menu. The keys are what's
  // written to the Sheet's "type" column, so don't rename one after you've used it.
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
    social: { label: 'Socialize', emoji: '🐾' },
    weight: { label: 'Weight', emoji: '⚖️' },
  },

  // Minutes since the last event before a card turns amber, then red.
  // Use null to switch a warning off.
  thresholds: {
    pee: { amber: 90, red: 150 },
    poop: { amber: 8 * 60, red: 14 * 60 },
    meal: { amber: 5 * 60, red: 7 * 60 }, // ignored once today's meals are all logged
  },

  // Guides that change as he grows. These are common rules of thumb, not vet
  // advice. The first row whose untilWeeks is above his age is the one used.
  // sleepHours: per 24h. awake: minutes before "Nap soon", then "Overtired".
  // The rest are typical ranges that Trends compares him with: pees, poops and
  // daytime naps a day, and potty breaks in a night.
  ageGuide: [
    {
      untilWeeks: 16, sleepHours: [18, 20], awake: { amber: 60, red: 90 },
      peesPerDay: [8, 12], poopsPerDay: [3, 5], napsPerDay: [4, 6], nightBreaks: [1, 2],
    },
    {
      untilWeeks: 26, sleepHours: [16, 18], awake: { amber: 90, red: 120 },
      peesPerDay: [6, 10], poopsPerDay: [2, 4], napsPerDay: [3, 5], nightBreaks: [0, 1],
    },
    {
      untilWeeks: 52, sleepHours: [14, 16], awake: { amber: 120, red: 180 },
      peesPerDay: [5, 7], poopsPerDay: [1, 3], napsPerDay: [2, 4], nightBreaks: [0, 1],
    },
    {
      untilWeeks: null, sleepHours: [12, 14], awake: { amber: 180, red: 240 },
      peesPerDay: [4, 6], poopsPerDay: [1, 3], napsPerDay: [1, 3], nightBreaks: [0, 0],
    },
  ],
  exerciseMinPerMonthOfAge: 5, // length of one walk or play session

  // Sleep that starts between these hours (24h clock) is overnight sleep: a pee
  // or poop before night.end is a quick break, not the end of it.
  night: { start: 22, end: 6 },
  nightBreakMin: 10, // awake time counted for each of those breaks

  mealsPerDay: 3,

  // Accident-free days that count as house-trained. A whole number of weeks.
  houseTrainedDays: 21,
  accidentNote: "Most puppies aren't reliable until 4–6 months.",

  // One-tap choices in the logging sheet.
  mealAmounts: ['1/4 cup', '1/2 cup', '3/4 cup', '1 cup'],
  durations: [5, 10, 15, 30],
  skills: ['Sit', 'Name', 'Come', 'Leave it', 'Stay', 'Crate', 'Leash'],
  socialKinds: ['New person', 'Dog', 'Kids', 'Sound', 'Place', 'Surface', 'Handling', 'Car'],
  socialWindowWeeks: 16, // new things are easiest to accept before about this age

  // How many days of history the phone downloads (weights and accidents are
  // always all-time). 28 = four whole weeks, for week-over-week trends.
  historyDays: 28,
};
