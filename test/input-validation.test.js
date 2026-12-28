import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { startIntegrationServer, waitFor } from "./helpers/integration.js";

describe("client input validation", () => {
	let context;
	let userCount = 0;

	async function connectGuest() {
		const client = await context.connectClient();
		onTestFinished(() => { client.disconnect(); });
		return client;
	}

	async function createUser(name) {
		userCount++;
		const client = await context.connectClient();
		const accountName = `${name.toUpperCase()}${userCount}`;
		const email = `${name.toLowerCase()}${userCount}@example.com`;
		const { MemberNumber } = await context.createAccount(client, accountName, name, email);
		// Leaving destroys any room; the query confirms the server has done so before the next test.
		onTestFinished(async () => {
			client.emit("ChatRoomLeave", "");
			await context.emitAndWait(client, "AccountQuery", "AccountQueryResult", { Query: "EmailStatus" });
			client.disconnect();
		});
		return { client, accountName, email, MemberNumber };
	}

	function validRoom(admin) {
		return {
			Name: "Validation Room",
			Description: "",
			Background: "",
			Language: "EN",
			Visibility: ["All"],
			Access: ["All"],
			Admin: [admin.MemberNumber],
			Ban: []
		};
	}

	beforeAll(async () => {
		context = await startIntegrationServer();
	});

	afterAll(async () => {
		if (context) await context.close();
	});

	it.each([
		["the character name contains digits", { AccountName: "INVALID1", Name: "Alice1", Password: "PASS123", Email: "test@example.com" }],
		["the character name exceeds 20 characters", { AccountName: "INVALID2", Name: "A".repeat(21), Password: "PASS123", Email: "test@example.com" }],
		["the account name contains a hyphen", { AccountName: "INVALID-NAME", Name: "Alice", Password: "PASS123", Email: "test@example.com" }],
		["the account name exceeds 20 characters", { AccountName: "A".repeat(21), Name: "Alice", Password: "PASS123", Email: "test@example.com" }],
		["the password contains punctuation", { AccountName: "INVALID5", Name: "Alice", Password: "bad!", Email: "test@example.com" }],
		["the password exceeds 20 characters", { AccountName: "INVALID6", Name: "Alice", Password: "A".repeat(21), Email: "test@example.com" }],
		["the email address contains spaces", { AccountName: "INVALID7", Name: "Alice", Password: "PASS123", Email: "bad email@example.com" }],
		["the email address exceeds 100 characters", { AccountName: "INVALID8", Name: "Alice", Password: "PASS123", Email: `${"a".repeat(95)}@example.com` }]
	])("does not create an account when %s", async (_, request) => {
		const guest = await connectGuest();

		const responses = [];
		guest.on("CreationResponse", response => responses.push(response));
		guest.emit("AccountCreate", request);
		// Invalid account data is silently ignored, so allow time for an unexpected creation response.
		await new Promise(resolve => setTimeout(resolve, 300));
		expect(responses).toEqual([]);
		expect(await context.emitAndWait(guest, "AccountLogin", "LoginResponse", {
			AccountName: request.AccountName,
			Password: request.Password
		})).toBe("InvalidNamePassword");
	});

	it("creates an account with a blank email address", async () => {
		const guest = await connectGuest();

		expect((await context.createAccount(guest, "VALID1", "Alice Smith", "")).ServerAnswer).toBe("AccountCreated");
		expect(await context.emitAndWait(guest, "AccountQuery", "AccountQueryResult", {
			Query: "EmailStatus"
		})).toEqual({ Query: "EmailStatus", Result: false });
	});

	it.each([
		["contains spaces", "invalid email@example.com"],
		["exceeds 100 characters", `${"a".repeat(95)}@example.com`]
	])("rejects an email update when the new address %s", async (_, newEmail) => {
		const alice = await createUser("Alice");
		expect(await context.emitAndWait(alice.client, "AccountUpdateEmail", "AccountQueryResult", {
			EmailOld: alice.email,
			EmailNew: newEmail
		})).toEqual({ Query: "EmailUpdate", Result: false });
		expect((await context.getAccount(alice.accountName)).Email).toBe(alice.email);
	});

	describe("password reset", () => {
		let validRequest;

		// The server allows one reset email every five seconds, so these tests share a pending reset.
		// Rejected attempts don't use it up.
		beforeAll(async () => {
			const owner = await context.connectClient();
			await context.createAccount(owner, "RESETUSER", "Reset", "reset@example.com");
			owner.disconnect();

			const guest = await context.connectClient();
			expect(await context.emitAndWait(guest, "PasswordReset", "PasswordResetResponse", "reset@example.com"))
				.toBe("EmailSent");
			guest.disconnect();

			validRequest = {
				AccountName: "RESETUSER",
				ResetNumber: context.sentEmails.at(-1).html.match(/Reset Number: (\d+)/)[1],
				NewPassword: "NEWPASS"
			};
		});

		async function resetPassword(request) {
			const guest = await connectGuest();
			return context.emitAndWait(guest, "PasswordResetProcess", "PasswordResetResponse", request);
		}

		it("accepts a valid request", async () => {
			expect(await resetPassword(validRequest)).toBe("PasswordResetSuccessful");
		});

		it.each([
			["the new password contains punctuation", valid => ({ ...valid, NewPassword: "bad!" })],
			["the request is null", () => null],
			["the request is an array", () => []],
			["the request is empty", () => ({})],
			["the account name is not a string", valid => ({ ...valid, AccountName: 123 })],
			["the reset number is not a string", valid => ({ ...valid, ResetNumber: Number(valid.ResetNumber) })],
			["the new password is not a string", valid => ({ ...valid, NewPassword: ["NEWPASS"] })]
		])("rejects a request when %s", async (_, makeRequest) => {
			expect(await resetPassword(makeRequest(validRequest))).toBe("InvalidPasswordResetInfo");
		});
	});

	it("creates a room when all its fields are valid", async () => {
		const alice = await createUser("Alice");
		expect(await context.emitAndWait(alice.client, "ChatRoomCreate", "ChatRoomCreateResponse", validRoom(alice)))
			.toBe("ChatRoomCreated");
	});

	it.each([
		["the name is empty", { Name: "" }],
		["the name contains a tab", { Name: "A\tB" }],
		["the name contains an accented character", { Name: "Room\u00e9" }],
		["the name exceeds 20 characters", { Name: "A".repeat(21) }],
		["the background exceeds 100 characters", { Background: "a".repeat(101) }]
	])("does not create a room when %s", async (_, invalidFields) => {
		const alice = await createUser("Alice");
		expect(await context.emitAndWait(alice.client, "ChatRoomCreate", "ChatRoomCreateResponse", {
			...validRoom(alice),
			...invalidFields
		})).toBe("InvalidRoomData");
	});

	describe("nickname updates", () => {
		const validNickname = "Zo\u00eb-2";
		let alice;
		let bob;

		beforeEach(async () => {
			alice = await createUser("Alice");
			bob = await createUser("Bob");
			const room = validRoom(alice);
			expect(await context.emitAndWait(alice.client, "ChatRoomCreate", "ChatRoomCreateResponse", room))
				.toBe("ChatRoomCreated");
			expect(await context.emitAndWait(bob.client, "ChatRoomJoin", "ChatRoomSearchResponse", {
				Name: room.Name
			})).toBe("JoinedRoom");
		});

		async function updateAliceAndSync(update) {
			const sync = waitFor(bob.client, "ChatRoomSyncCharacter");
			alice.client.emit("AccountUpdate", update);
			return (await sync).Character;
		}

		it("syncs a valid nickname to others in the room", async () => {
			expect((await updateAliceAndSync({ Nickname: validNickname })).Nickname).toBe(validNickname);
		});

		it.each([
			["contains an underscore", "Bad_Name"],
			["contains punctuation", "Bad!"],
			["exceeds 20 characters", "A".repeat(21)],
			["is empty", ""],
			["is a number", 123],
			["is an object", {}],
			["is an array", []]
		])("keeps the current nickname when the new one %s", async (_, nickname) => {
			await updateAliceAndSync({ Nickname: validNickname });
			// The description change forces a sync even though the nickname is rejected.
			const character = await updateAliceAndSync({ Nickname: nickname, Description: "Updated profile" });
			expect(character.Nickname).toBe(validNickname);
		});
	});

	it.each([
		["null", null],
		["an array", []],
		["a string", "not an object"],
		["a number", 123]
	])("keeps serving the account after an account update that is %s", async (_, payload) => {
		const alice = await createUser("Alice");
		alice.client.emit("AccountUpdate", payload);
		expect(await context.emitAndWait(alice.client, "AccountQuery", "AccountQueryResult", {
			Query: "EmailStatus"
		})).toEqual({ Query: "EmailStatus", Result: true });
	});
});
