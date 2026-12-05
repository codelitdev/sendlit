import { contract } from "@sendlit/api-contract";
import type { Body, HttpClient, Ok } from "../http";
import { assertId } from "../validate";

const routes = contract.forms;

/** A public signup form, with its hosted page `url`. */
export type SignupForm = Ok<typeof routes.get>;
export type CreateSignupFormInput = Body<typeof routes.create>;
export type UpdateSignupFormInput = Body<typeof routes.update>;
export type SubmitSignupFormInput = Body<typeof routes.submit>;
export type SignupFormSubmission = Ok<typeof routes.submit>;
export type SignupConfirmation = Ok<typeof routes.confirm>;
/** Who pressed the confirm button, kept in the contact's consent history. */
export type ConfirmSignupOptions = Omit<Body<typeof routes.confirm>, "token">;

/** Signup forms: people subscribe on the hosted page, through an HTML form
 * posting to it, or through `submit` from your own server. */
export class Forms {
  constructor(private readonly http: HttpClient) {}

  async list(): Promise<Ok<typeof routes.list>> {
    return this.http.request(routes.list);
  }

  /** Double opt-in (the default) needs a sending mailbox: without one this
   * fails with 422 `confirmation_sender_unavailable`. */
  async create(input: CreateSignupFormInput): Promise<SignupForm> {
    return this.http.request(routes.create, { body: input });
  }

  async get(formId: string): Promise<SignupForm> {
    return this.http.request(routes.get, {
      params: { formId: assertId(formId, "formId") },
    });
  }

  async update(formId: string, input: UpdateSignupFormInput): Promise<SignupForm> {
    return this.http.request(routes.update, {
      params: { formId: assertId(formId, "formId") },
      body: input,
    });
  }

  async remove(formId: string): Promise<void> {
    await this.http.request(routes.remove, {
      params: { formId: assertId(formId, "formId") },
    });
  }

  /**
   * Signs someone up through the form from your server. A double opt-in
   * form emails them a confirmation link; pass `clientIp` so the per-IP
   * rate limit applies to them rather than to your server.
   */
  async submit(
    formId: string,
    input: SubmitSignupFormInput,
  ): Promise<SignupFormSubmission> {
    return this.http.request(routes.submit, {
      params: { formId: assertId(formId, "formId") },
      body: input,
    });
  }

  /**
   * Confirms a double opt-in signup from the token in its link, for a
   * confirmation page you host (`confirmation.url` on `submit`). Call it only
   * when the person presses a button there: link scanners open links too.
   * Pass the person's `clientIp` and `userAgent` to record them as the
   * confirmation's in their consent history; without them it keeps the
   * signup's.
   */
  async confirm(
    formId: string,
    token: string,
    options: ConfirmSignupOptions = {},
  ): Promise<SignupConfirmation> {
    return this.http.request(routes.confirm, {
      params: { formId: assertId(formId, "formId") },
      body: { ...options, token },
    });
  }
}
