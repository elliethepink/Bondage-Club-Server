import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startIntegrationServer } from "./helpers/integration.js";

describe("account authentication and password reset messages", () => {
	let context;
	let alice;
	let aliceAccount;
	let recovery;

	beforeAll(async () => {
		context = await startIntegrationServer();
		alice = await context.connectClient();
		aliceAccount = await context.createAccount(alice, "ALICE", "Alice", "alice@example.com");
		recovery = await context.connectClient();
	});

	afterAll(async () => {
		if (context) await context.close();
	});

	it("rejects invalid account creation and login requests", async () => {
		expect(await context.emitAndWait(recovery, "AccountCreate", "CreationResponse", {}))
			.toBe("Invalid account information");
		expect(await context.emitAndWait(recovery, "AccountLogin", "LoginResponse", {
			AccountName: "missing",
			Password: "bad"
		})).toBe("InvalidNamePassword");
	});

	it("resets a password, logs in with it, and accepts account disconnect", async () => {
		expect(await context.emitAndWait(
			recovery,
			"PasswordReset",
			"PasswordResetResponse",
			"alice@example.com"
		)).toBe("EmailSent");
		expect(context.sentEmails).toHaveLength(1);
		const resetNumber = context.sentEmails[0].html.match(/Reset Number: (\d+)/)[1];

		expect(await context.emitAndWait(recovery, "PasswordResetProcess", "PasswordResetResponse", {
			AccountName: "ALICE",
			ResetNumber: resetNumber,
			NewPassword: "NEWPASS"
		})).toBe("PasswordResetSuccessful");

		alice.emit("AccountDisconnect");
		const disconnectedPromise = new Promise(resolve => alice.once("disconnect", resolve));
		alice.disconnect();
		const disconnected = await disconnectedPromise;
		expect(disconnected).toBeDefined();

		const login = await context.emitAndWait(recovery, "AccountLogin", "LoginResponse", {
			AccountName: "ALICE",
			Password: "NEWPASS"
		});
		expect(login.MemberNumber).toBe(aliceAccount.MemberNumber);
		recovery.emit("AccountDisconnect");
	});
});
