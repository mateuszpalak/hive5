import { defineMessages } from '@/shell';

export const settingsValueMessages = defineMessages(
  'agents.settingsValues',
  {
    brake: 'brake at {runs} runs or {percent}%',
    exceptions: { one: '{count} channel exception', other: '{count} channel exceptions' },
    rules: { one: '{count} "Always allow" rule', other: '{count} "Always allow" rules' },
    noRules: 'no rules',
    stopRules: { one: '{count} own, built-in ones always apply', other: '{count} own, built-in ones always apply' },
    noStopRules: 'only the built-in ones',
    projects: { one: '{count} project with its own hosts', other: '{count} projects with their own hosts' },
    waiting: { one: '{count} waits for a decision', other: '{count} wait for a decision' },
    failed: { one: '{count} could not be removed', other: '{count} could not be removed' },
  },
  {
    brake: 'hamulec przy {runs} przebiegach albo {percent}%',
    exceptions: { one: '{count} wyjątek dla kanału', few: '{count} wyjątki dla kanałów', many: '{count} wyjątków dla kanałów', other: '{count} wyjątku dla kanału' },
    rules: { one: '{count} reguła „Zawsze pozwalaj”', few: '{count} reguły „Zawsze pozwalaj”', many: '{count} reguł „Zawsze pozwalaj”', other: '{count} reguły „Zawsze pozwalaj”' },
    noRules: 'brak reguł',
    stopRules: {
      one: '{count} własna, wbudowane działają zawsze',
      few: '{count} własne, wbudowane działają zawsze',
      many: '{count} własnych, wbudowane działają zawsze',
      other: '{count} własnej, wbudowane działają zawsze',
    },
    noStopRules: 'tylko wbudowane',
    projects: { one: '{count} projekt z własnymi hostami', few: '{count} projekty z własnymi hostami', many: '{count} projektów z własnymi hostami', other: '{count} projektu z własnymi hostami' },
    waiting: { one: '{count} czeka na decyzję', few: '{count} czekają na decyzję', many: '{count} czeka na decyzję', other: '{count} czeka na decyzję' },
    failed: { one: '{count} nie udało się usunąć', few: '{count} nie udało się usunąć', many: '{count} nie udało się usunąć', other: '{count} nie udało się usunąć' },
  },
);
