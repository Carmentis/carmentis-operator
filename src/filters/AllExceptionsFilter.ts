import {
	ExceptionFilter,
	Catch,
	ArgumentsHost,
	HttpException,
	BadRequestException,
	Logger,
	UnauthorizedException,
	ForbiddenException,
} from '@nestjs/common';
import { isAdminUiPath } from '../utils/AdminPaths';

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
	private logger = new Logger(AllExceptionsFilter.name);
	catch(exception: unknown, host: ArgumentsHost) {
		const ctx = host.switchToHttp();
		const request = ctx.getRequest();
		const response = ctx.getResponse();

		// Redirect to login for auth failures on admin UI paths
		const isAuthFailure =
			exception instanceof UnauthorizedException ||
			exception instanceof ForbiddenException;
		const path = request?.url ?? '';
		if (
			isAuthFailure &&
			isAdminUiPath(path) &&
			!path.startsWith('/admin/login')
		) {
			const next = encodeURIComponent(path);
			return response.redirect(`/admin/login?next=${next}`);
		}

		let status = 500;
		let errorResponse: any = {
			message: 'Internal server error',
		};

		// Logger la stack côté serveur uniquement
		if (exception instanceof HttpException) {
			this.logger.error(exception.message);
			status = exception.getStatus();
			const exceptionResponse = exception.getResponse();

			// Extraire le message proprement
			errorResponse = typeof exceptionResponse === 'object'
				? exceptionResponse
				: { message: exceptionResponse };
		} else if (exception instanceof Error) {
			// Errors raised by express middlewares (e.g. body-parser's 413 "request entity too large")
			// are not HttpExceptions but carry their own client-error status: keep it instead of answering 500.
			const clientStatus = AllExceptionsFilter.getClientErrorStatus(exception);
			if (clientStatus !== undefined) {
				this.logger.warn(`${clientStatus} on ${path}: ${exception.message}`);
				status = clientStatus;
			} else {
				console.error("Error:", exception.stack);
			}
			errorResponse = {
				message: exception.message || 'Internal server error',
			};
		} else {
			console.error('Exception inconnue :', exception);
		}

		// Retourner uniquement une erreur propre à l'utilisateur (sans stack trace)
		if (response.status) {
			response.status(status).json(errorResponse);
		} else {
			throw new BadRequestException(errorResponse);
		}
	}

	/**
	 * Returns the 4xx status carried by a non-Nest error (http-errors convention used by body-parser),
	 * or undefined when the error has none.
	 */
	private static getClientErrorStatus(error: Error): number | undefined {
		const { status, statusCode } = error as Error & { status?: unknown, statusCode?: unknown };
		const candidate = typeof status === 'number' ? status : statusCode;
		if (typeof candidate === 'number' && candidate >= 400 && candidate < 500) {
			return candidate;
		}
		return undefined;
	}
}
