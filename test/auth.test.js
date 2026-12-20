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
		for (const payload of [null, [], {}, { Name: 123, AccountName: "USER", Password: "PASS123", Email: "test@example.com" }]) {
			expect(await context.emitAndWait(recovery, "AccountCreate", "CreationResponse", payload))
				.toBe("Invalid account information");
		}

		for (const payload of [
			null,
			[],
			{},
			{ AccountName: 123, Password: "bad" },
			{ AccountName: "missing", Password: ["bad"] }
		]) {
			expect(await context.emitAndWait(recovery, "AccountLogin", "LoginResponse", payload))
				.toBe("InvalidNamePassword");
		}

		const responses = [];
		const onResetResponse = response => responses.push(response);
		recovery.on("PasswordResetResponse", onResetResponse);
		for (const payload of [null, [], {}, 123]) {
			recovery.emit("PasswordReset", payload);
		}
		await new Promise(resolve => setTimeout(resolve, 300));
		recovery.off("PasswordResetResponse", onResetResponse);
		expect(responses).toEqual([]);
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
