import type { SERVER_MESSAGES_EVIDENCE_EN } from './server-messages.evidence.en.ts';
import type { ServerTranslation } from './server-messages.ts';

export const SERVER_MESSAGES_EVIDENCE_PL: ServerTranslation<typeof SERVER_MESSAGES_EVIDENCE_EN> = {
  evidenceNotUsed: 'Ten workflow nie zbiera dowodów dla kryteriów akceptacji',
  evidenceNeedsProof: 'Napisz, co zostało sprawdzone, albo dodaj link lub plik',
  evidenceChanged: 'Kryteria lub wynik zmieniły się w międzyczasie; sprawdź je jeszcze raz',
  evidenceTooManyFiles: 'Przebieg może mieć najwyżej {max} plików z dowodami',
  evidenceFileType: 'Dowodem może być obraz (PNG, JPEG, GIF, WebP), nagranie (MP4, WebM), PDF albo zwykły plik tekstowy',
  evidenceFileEmpty: 'Plik jest pusty',
  commandChecksUnavailable: 'Polecenia nie mogą teraz działać. Odśwież stronę, żeby zobaczyć dlaczego.',
  commandChecksOwnerOnly: 'Te polecenia może uruchomić tylko właściciel urządzenia',
  commandChecksRunning: 'Polecenia już działają',
};
