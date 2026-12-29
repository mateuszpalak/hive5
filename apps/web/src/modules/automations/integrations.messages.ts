import { defineMessages } from '@/shell';

export const integrationsMessages = defineMessages(
  'automations.integrations',
  {
    savingTurnsOn: 'Saving turns it on.',
    notSavedYet: 'Not saved yet: click Save.',
    webhookAfterSave: 'The webhook at {url} starts working only after Save. Until then every delivery is rejected (401).',
    webhookNeedsSave: 'Deliveries to this address are accepted only after you save: the server checks each signature against the saved webhook secret. “Test the connection” does not save.',
  },
  {
    savingTurnsOn: 'Zapisanie ją włączy.',
    notSavedYet: 'Jeszcze nie zapisano: kliknij Zapisz.',
    webhookAfterSave: 'Webhook pod adresem {url} zacznie działać dopiero po zapisaniu. Do tego czasu każde dostarczenie jest odrzucane (401).',
    webhookNeedsSave: 'Dostarczenia na ten adres są przyjmowane dopiero po zapisaniu: serwer sprawdza każdy podpis względem zapisanego sekretu webhooka. „Testuj połączenie” niczego nie zapisuje.',
  },
);
