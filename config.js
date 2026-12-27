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
  // Use null to switch a warning off. Pee and meal warnings change as he grows,
  // so they live in ageGuide below.
  thresholds: {
    poop: { amber: 8 * 60, red: 14 * 60 },
  },

  // Guides that change as he grows. These are common rules of thumb, not vet
  // advice, and they assume a medium-sized dog: small breeds often need more
  // meals for longer, and large breeds mature later. A vet's advice wins.
  // The first row whose untilWeeks is above his age is the one used (null = adult).
  //   sleepHours: per 24h.
  //   awake: minutes awake before "Nap soon", then "Overtired".
  //   pee, meal: minutes since the last one before the card turns amber, then red.
  //   mealsPerDay: how many meals make a full day.
  // The rest are typical ranges that Trends compares him with: pees, poops and
  // daytime naps a day, and potty breaks in a night.
  ageGuide: [
    {
      untilWeeks: 12, sleepHours: [18, 20], awake: { amber: 60, red: 90 },
      napsPerDay: [4, 6], peesPerDay: [8, 12], poopsPerDay: [3, 5], nightBreaks: [1, 2],
      pee: { amber: 90, red: 150 }, meal: { amber: 5 * 60, red: 7 * 60 }, mealsPerDay: 3,
    },
    {
      untilWeeks: 16, sleepHours: [16, 19], awake: { amber: 60, red: 90 },
      napsPerDay: [4, 6], peesPerDay: [7, 11], poopsPerDay: [3, 5], nightBreaks: [0, 2],
      pee: { amber: 120, red: 180 }, meal: { amber: 5 * 60, red: 7 * 60 }, mealsPerDay: 3,
    },
    {
      untilWeeks: 20, sleepHours: [15, 18], awake: { amber: 75, red: 120 },
      napsPerDay: [3, 5], peesPerDay: [6, 10], poopsPerDay: [2, 4], nightBreaks: [0, 1],
      pee: { amber: 150, red: 210 }, meal: { amber: 5 * 60, red: 7 * 60 }, mealsPerDay: 3,
    },
    {
      untilWeeks: 26, sleepHours: [14, 17], awake: { amber: 90, red: 150 },
      napsPerDay: [3, 4], peesPerDay: [5, 9], poopsPerDay: [2, 4], nightBreaks: [0, 1],
      pee: { amber: 180, red: 240 }, meal: { amber: 5 * 60, red: 7 * 60 }, mealsPerDay: 3,
    },
    {
      untilWeeks: 39, sleepHours: [13, 16], awake: { amber: 120, red: 210 },
      napsPerDay: [2, 3], peesPerDay: [4, 7], poopsPerDay: [1, 3], nightBreaks: [0, 1],
      pee: { amber: 240, red: 300 }, meal: { amber: 12 * 60, red: 14 * 60 }, mealsPerDay: 2,
    },
    {
      untilWeeks: 52, sleepHours: [12, 15], awake: { amber: 120, red: 240 },
      napsPerDay: [2, 3], peesPerDay: [4, 6], poopsPerDay: [1, 3], nightBreaks: [0, 0],
      pee: { amber: 300, red: 360 }, meal: { amber: 12 * 60, red: 14 * 60 }, mealsPerDay: 2,
    },
    {
      untilWeeks: null, sleepHours: [12, 14], awake: { amber: 180, red: 240 },
      napsPerDay: [1, 3], peesPerDay: [3, 5], poopsPerDay: [1, 3], nightBreaks: [0, 0],
      pee: { amber: 360, red: 480 }, meal: { amber: 12 * 60, red: 14 * 60 }, mealsPerDay: 2,
    },
  ],

  // One walk is about this many minutes for each month of age (the "5-minute
  // rule"), up to exerciseMaxMin. It has no scientific backing, so it's a soft
  // guide and never turns anything amber or red.
  exerciseMinPerMonthOfAge: 5,
  exerciseMaxMin: 60,
  walksPerDay: 2,
  // About how long he can hold it: his age in months plus one hour, up to this.
  holdMaxHours: 8,

  // Sleep that starts between these hours (24h clock) is overnight sleep: a pee
  // or poop before night.end is a quick break, not the end of it. If a stay away
  // starts or ends overnight, wakeBy is how late his wake-up can still be logged
  // before the app gives up on it.
  night: { start: 22, end: 6, wakeBy: 12 },
  nightBreakMin: 10, // awake time counted for each of those breaks

  // Accident-free days that count as house-trained. A whole number of weeks.
  houseTrainedDays: 21,
  accidentNote: "Most puppies aren't reliable until 4–6 months.",
  accidentNoteUntilWeeks: 26, // the note goes away at this age

  // One-tap choices in the logging sheet.
  mealAmounts: ['1/4 cup', '1/2 cup', '3/4 cup', '1 cup'],
  durations: [5, 10, 15, 30],
  skills: ['Sit', 'Name', 'Come', 'Leave it', 'Stay', 'Crate', 'Leash'],
  socialKinds: ['New person', 'Dog', 'Kids', 'Sound', 'Place', 'Surface', 'Handling', 'Car'],
  socialWindowWeeks: 16, // new things are easiest to accept before about this age
  socialTipsUntilWeeks: 52, // after the window, tips carry on (at the lowest priority) until this age
  // The tip shown when one of those kinds hasn't been logged this week.
  socialIdeas: {
    'New person': 'No new people this week: have a friend in a hat or glasses say hello.',
    Dog: 'No new dogs this week: meet a calm, vaccinated dog.',
    Kids: 'No kids this week: let him watch children play from a comfy distance.',
    Sound: 'No new sounds this week: try the vacuum or doorbell from a distance, with treats.',
    Place: 'No new places this week: carry him somewhere new, like outside a shop.',
    Surface: 'No new surfaces this week: try tile, gravel, a metal lid or a wobbly board.',
    Handling: 'No handling practice this week: touch his paws, ears and mouth, with treats.',
    Car: 'No car rides this week: try a short, happy trip.',
  },

  // What's going on at each age, shown under "This week" in Trends. Rules of
  // thumb again. The first row whose untilWeeks is above his age is the one used.
  stages: [
    {
      untilWeeks: 12,
      name: 'First experiences',
      about: 'Prime socialization time, with a first fear period. Keep new things calm, happy and short.',
      focus: ['Gentle handling', 'Crate comfort', 'His name', 'Sit'],
      skills: ['Name', 'Sit', 'Crate'],
    },
    {
      untilWeeks: 16,
      name: 'Window closing, teething starting',
      about: 'The easiest window for new things is roughly the first 3 months, and it fades by about 16 weeks. Teething starts.',
      focus: ['Safe new experiences first', 'Bite inhibition and chew toys', 'Come', 'Getting used to the leash'],
      skills: ['Come', 'Leash', 'Leave it'],
    },
    {
      untilWeeks: 20,
      name: 'Teething',
      about: 'Chewing is in full swing. Give him plenty of things he is allowed to chew.',
      focus: ['Chewing outlets', 'Leave it', 'Short time alone', 'First loose-leash walks'],
      skills: ['Leave it', 'Leash', 'Crate'],
    },
    {
      untilWeeks: 26,
      name: 'Building reliability',
      about: 'Adult teeth are usually in by about 6 months. Now make the basics hold up in the real world.',
      focus: ['Stay', 'Loose leash walking', 'Commands around distractions', 'Longer time alone'],
      skills: ['Stay', 'Leash', 'Come'],
    },
    {
      untilWeeks: 39,
      name: 'Early adolescence',
      about: 'Selective hearing is normal now, and a second fear period is possible.',
      focus: ['Recall', 'Impulse control', 'Consistency'],
      skills: ['Come', 'Leave it', 'Stay'],
    },
    {
      untilWeeks: 52,
      name: 'Adolescence',
      about: 'Testing the rules is normal. Keep asking for what he already knows.',
      focus: ['Recall', 'Impulse control', 'Consistency'],
      skills: ['Come', 'Leave it', 'Stay'],
    },
    {
      untilWeeks: null,
      name: 'Young adult',
      about: 'Growing up. Keep the good habits going.',
      focus: ['Keep recall sharp', 'Daily exercise', 'Refresh old skills'],
      skills: ['Come', 'Leave it'],
    },
  ],

  // How many days of history the phone downloads (weights and accidents are
  // always all-time). 28 = four whole weeks, for week-over-week trends.
  historyDays: 28,
};
