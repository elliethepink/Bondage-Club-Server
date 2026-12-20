import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startIntegrationServer, waitFor } from "./helpers/integration.js";

describe("client input validation", () => {
	let context;
	let alice;
	let bob;
	let guest;
	let aliceAccount;

	beforeAll(async () => {
		context = await startIntegrationServer();
		alice = await context.connectClient();
		aliceAccount = await context.createAccount(alice, "ALICE", "Alice", "alice@example.com");
		bob = await context.connectClient();
		await context.createAccount(bob, "BOB", "Bob", "bob@example.com");
		guest = await context.connectClient();
	});

	afterAll(async () => {
		if (context) await context.close();
	});

	it("does not create accounts with invalid character names, account names, passwords or emails", async () => {
		const cases = [
			{ AccountName: "INVALID1", Name: "Alice1", Password: "PASS123", Email: "test@example.com" }, // Character names cannot contain digits.
			{ AccountName: "INVALID2", Name: "A".repeat(21), Password: "PASS123", Email: "test@example.com" }, // Character name exceeds 20 characters.
			{ AccountName: "INVALID-NAME", Name: "Alice", Password: "PASS123", Email: "test@example.com" }, // Account names cannot contain hyphens.
			{ AccountName: "A".repeat(21), Name: "Alice", Password: "PASS123", Email: "test@example.com" }, // Account name exceeds 20 characters.
			{ AccountName: "INVALID5", Name: "Alice", Password: "bad!", Email: "test@example.com" }, // Passwords cannot contain punctuation.
			{ AccountName: "INVALID6", Name: "Alice", Password: "A".repeat(21), Email: "test@example.com" }, // Password exceeds 20 characters.
			{ AccountName: "INVALID7", Name: "Alice", Password: "PASS123", Email: "bad email@example.com" }, // Email addresses cannot contain spaces.
			{ AccountName: "INVALID8", Name: "Alice", Password: "PASS123", Email: `${"a".repeat(95)}@example.com` } // Email address exceeds 100 characters.
		];

		for (const request of cases) {
			const responses = [];
			const onCreation = response => responses.push(response);
			guest.on("CreationResponse", onCreation);
			guest.emit("AccountCreate", request);
			// Invalid account data is silently ignored, so allow time for an unexpected creation response.
			await new Promise(resolve => setTimeout(resolve, 300));
			guest.off("CreationResponse", onCreation);
			expect(responses, JSON.stringify(request)).toEqual([]);
			expect(await context.emitAndWait(guest, "AccountLogin", "LoginResponse", {
				AccountName: request.AccountName,
				Password: request.Password
			}), JSON.stringify(request)).toBe("InvalidNamePassword");
		}

		expect((await context.createAccount(guest, "VALID1", "Alice Smith", "")).ServerAnswer).toBe("AccountCreated");
	});

	it("rejects invalid email updates and reset-process input", async () => {
		for (const email of ["invalid email@example.com", `${"a".repeat(95)}@example.com`]) {
			expect(await context.emitAndWait(alice, "AccountUpdateEmail", "AccountQueryResult", {
				EmailOld: "alice@example.com",
				EmailNew: email
			})).toEqual({ Query: "EmailUpdate", Result: false });
		}
		expect(await context.emitAndWait(alice, "AccountQuery", "AccountQueryResult", {
			Query: "EmailStatus"
		})).toEqual({ Query: "EmailStatus", Result: true });

		const recovery = await context.connectClient();
		for (const request of [
			{ AccountName: "BAD-NAME", ResetNumber: "123", NewPassword: "PASS123" },
			{ AccountName: "ALICE", ResetNumber: "123", NewPassword: "bad!" },
			{ AccountName: "ALICE", ResetNumber: "not-numeric", NewPassword: "PASS123" },
			{ AccountName: "ALICE", ResetNumber: "1".repeat(21), NewPassword: "PASS123" },
			null,
			[],
			{},
			{ AccountName: 123, ResetNumber: "123", NewPassword: "PASS123" },
			{ AccountName: "ALICE", ResetNumber: 123, NewPassword: "PASS123" },
			{ AccountName: "ALICE", ResetNumber: "123", NewPassword: ["PASS123"] }
		]) {
			expect(await context.emitAndWait(recovery, "PasswordResetProcess", "PasswordResetResponse", request))
				.toBe("InvalidPasswordResetInfo");
		}
	});

	it("rejects invalid room names and preserves a valid nickname after invalid updates", async () => {
		const room = {
			Name: "Validation Room",
			Description: "",
			Background: "",
			Language: "EN",
			Visibility: ["All"],
			Access: ["All"],
			Admin: [aliceAccount.MemberNumber],
			Ban: []
		};
		for (const name of ["", "A\tB", "Room\u00e9", "A".repeat(21)]) {
			expect(await context.emitAndWait(alice, "ChatRoomCreate", "ChatRoomCreateResponse", {
				...room,
				Name: name
			})).toBe("InvalidRoomData");
		}
		expect(await context.emitAndWait(alice, "ChatRoomCreate", "ChatRoomCreateResponse", room))
			.toBe("ChatRoomCreated");
		expect(await context.emitAndWait(bob, "ChatRoomJoin", "ChatRoomSearchResponse", {
			Name: room.Name
		})).toBe("JoinedRoom");

		const validNickname = "Zo\u00eb-2";
		const validSync = waitFor(bob, "ChatRoomSyncCharacter");
		alice.emit("AccountUpdate", { Nickname: validNickname });
		expect((await validSync).Character.Nickname).toBe(validNickname);

		for (const nickname of ["Bad_Name", "Bad!", "A".repeat(21), "", "A".repeat(21), 123, {}, []]) {
			const sync = waitFor(bob, "ChatRoomSyncCharacter");
			alice.emit("AccountUpdate", { Nickname: nickname, Description: `Attempt ${nickname}` });
			expect((await sync).Character.Nickname).toBe(validNickname);
		}

		for (const payload of [null, [], "not an object", 123]) {
			alice.emit("AccountUpdate", payload);
			await new Promise(resolve => setTimeout(resolve, 50));
		}
		expect(await context.emitAndWait(alice, "AccountQuery", "AccountQueryResult", {
			Query: "EmailStatus"
		})).toEqual({ Query: "EmailStatus", Result: true });
	});
});
