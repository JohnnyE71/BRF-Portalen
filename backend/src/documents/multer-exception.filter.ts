import {
  ArgumentsHost,
  BadRequestException,
  Catch,
  ExceptionFilter,
  PayloadTooLargeException,
} from '@nestjs/common';
import type { Response } from 'express';
import { MulterError } from 'multer';

/** Översätter multers uppladdningsfel (t.ex. för stor fil) till tydliga HTTP-svar. */
@Catch(MulterError)
export class MulterExceptionFilter implements ExceptionFilter {
  catch(exception: MulterError, host: ArgumentsHost) {
    const response = host.switchToHttp().getResponse<Response>();

    if (exception.code === 'LIMIT_FILE_SIZE') {
      const body = new PayloadTooLargeException(
        'Filen överstiger maxstorleken på 50 MB.',
      ).getResponse();
      response.status(413).json(body);
      return;
    }

    const body = new BadRequestException(
      `Filuppladdning misslyckades: ${exception.message}`,
    ).getResponse();
    response.status(400).json(body);
  }
}
