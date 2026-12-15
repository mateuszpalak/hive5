import { defineMessages } from '@/shell';

export const avatarMessages = defineMessages(
  'agents.avatar',
  {
    legend: 'Avatar',
    upload: 'Upload image…',
    replace: 'Replace image…',
    remove: 'Remove image',
    help: 'The plush bee, or your own square image (PNG, JPEG or WebP).',
    notImage: 'This file is not an image.',
    tooLarge: 'The image is too detailed to store. Try a simpler one.',
    failed: 'Could not read the image',
  },
  {
    legend: 'Awatar',
    upload: 'Wgraj obraz…',
    replace: 'Zmień obraz…',
    remove: 'Usuń obraz',
    help: 'Pluszowa pszczoła albo Twój kwadratowy obraz (PNG, JPEG lub WebP).',
    notImage: 'Ten plik nie jest obrazem.',
    tooLarge: 'Obraz ma za dużo szczegółów, żeby go zapisać. Spróbuj prostszego.',
    failed: 'Nie udało się wczytać obrazu',
  },
);
