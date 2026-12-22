import { defineMessages } from '@/shell';

export const pairCodeMessages = defineMessages(
  'runners.pairCode',
  {
    'step.run': 'On the machine, as root or a user with sudo, run:',
    'step.runNote': 'The command contains no secret: you can paste it anywhere.',
    'step.approve': 'It prints an "Approve in Hive5" link and a code. Open the link while signed in here, check the name, system and address, and type the code it shows. Or enter the code here:',
    'code.label': 'Code shown on the machine',
    'code.check': 'Check the request',
    'wait.code': 'Waiting for you to approve the machine…',
    'wait.online': 'Paired as {name}. Waiting for it to come online…',
    useToken: 'Use a one-time token instead',
    useTokenHint: 'For a machine where nobody can open the link: a pairing token that works once.',
    useCode: 'Use the command without a secret',
  },
  {
    'step.run': 'Na maszynie, jako root albo użytkownik z sudo, uruchom:',
    'step.runNote': 'Polecenie nie zawiera sekretu: możesz je wkleić gdziekolwiek.',
    'step.approve': 'Wypisze link „Approve in Hive5” i kod. Otwórz link na swoim koncie Hive5, sprawdź nazwę, system i adres, a potem wpisz pokazany kod. Albo wpisz kod tutaj:',
    'code.label': 'Kod pokazany na maszynie',
    'code.check': 'Sprawdź prośbę',
    'wait.code': 'Czekam, aż zatwierdzisz maszynę…',
    'wait.online': 'Sparowano jako {name}. Czekam, aż będzie online…',
    useToken: 'Użyj jednorazowego tokenu',
    useTokenHint: 'Dla maszyny, przy której nikt nie otworzy linku: token parowania, który działa raz.',
    useCode: 'Użyj polecenia bez sekretu',
  },
);
