import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startIntegrationServer, waitFor } from "./helpers/integration.js";

describe("account messages", () => {
	let context;
	let alice;
	let bob;
	let aliceAccount;
	let bobAccount;

	beforeAll(async () => {
		context = await startIntegrationServer();
		alice = await context.connectClient();
		aliceAccount = await context.createAccount(alice, "ALICE", "Alice", "alice@example.com");
		bob = await context.connectClient();
		bobAccount = await context.createAccount(bob, "BOB", "Bob", "bob@example.com");
	});

	afterAll(async () => {
		if (context) await context.close();
	});

	it("persists allowed account updates and rejects protected or reserved fields", async () => {
		// Update editable profile data and include fields the server must reject or sanitize.
		alice.emit("AccountUpdate", {
			FriendList: [bobAccount.MemberNumber],
			Description: "Alice's profile",
			Nickname: "Ally",
			Name: "ChangedName",
			$blocked: "not persisted"
		});
		await expect.poll(async () => (await context.getAccount("ALICE"))?.Description)
			.toBe("Alice's profile");

		const account = await context.getAccount("ALICE");
		expect(account.Description).toBe("Alice's profile");
		expect(account.Nickname).toBe("Ally");
		expect(account.FriendList).toEqual([bobAccount.MemberNumber]);
		expect(account.Name).toBe("Alice");
		expect(account).not.toHaveProperty("$blocked");
	});

	it("returns mutual friends in the OnlineFriends query", async () => {
		// Online friends are visible only when both accounts have added each other.
		alice.emit("AccountUpdate", { FriendList: [bobAccount.MemberNumber] });
		await context.emitAndWait(alice, "AccountQuery", "AccountQueryResult", {
			Query: "EmailStatus"
		});
		bob.emit("AccountUpdate", { FriendList: [aliceAccount.MemberNumber] });
		// Use a response as a barrier so Bob's update is processed before querying Alice.
		await context.emitAndWait(bob, "AccountQuery", "AccountQueryResult", {
			Query: "EmailStatus"
		});

		// Confirm the mutual friendship appears in Alice's online-friends result.
		const friends = await context.emitAndWait(alice, "AccountQuery", "AccountQueryResult", {
			Query: "OnlineFriends"
		});
		expect(friends.Query).toBe("OnlineFriends");
		expect(friends.Result[0].MemberNumber).toBe(bobAccount.MemberNumber);
	});

	it("updates email when the old address matches", async () => {
		// A matching old address allows the account email to be changed.
		expect(await context.emitAndWait(alice, "AccountUpdateEmail", "AccountQueryResult", {
			EmailOld: "alice@example.com",
			EmailNew: "alice.updated@example.com"
		})).toEqual({ Query: "EmailUpdate", Result: true });
	});

	it("reports that an email address is linked", async () => {
		// Confirm the account still reports an email address linked.
		expect(await context.emitAndWait(alice, "AccountQuery", "AccountQueryResult", {
			Query: "EmailStatus"
		})).toEqual({ Query: "EmailStatus", Result: true });
	});

	it("rejects an email update when the old address does not match", async () => {
		const currentEmail = (await context.getAccount("ALICE")).Email;
		// A mismatched old address is rejected, and the stored address stays unchanged.
		expect(await context.emitAndWait(alice, "AccountUpdateEmail", "AccountQueryResult", {
			EmailOld: "wrong@example.com",
			EmailNew: "ignored@example.com"
		})).toEqual({ Query: "EmailUpdate", Result: false });
		expect((await context.getAccount("ALICE")).Email).toBe(currentEmail);
	});

	it("delivers valid friend beeps", async () => {
		alice.emit("AccountUpdate", { FriendList: [bobAccount.MemberNumber] });
		bob.emit("AccountUpdate", { FriendList: [aliceAccount.MemberNumber] });
		const beep = waitFor(bob, "AccountBeep");
		alice.emit("AccountBeep", {
			MemberNumber: bobAccount.MemberNumber,
			Message: "Hello",
			BeepType: "Normal",
			IsSecret: false
		});
		expect((await beep).Message).toBe("Hello");
	});

	it("ignores malformed friend beeps", async () => {
		const malformedBeeps = [];
		const onMalformedBeep = beep => malformedBeeps.push(beep);
		bob.on("AccountBeep", onMalformedBeep);
		for (const payload of [null, [], {}, { MemberNumber: "bad" }, { MemberNumber: 999999, BeepType: [] }]) {
			alice.emit("AccountBeep", payload);
		}
		await new Promise(resolve => setTimeout(resolve, 300));
		bob.off("AccountBeep", onMalformedBeep);
		expect(malformedBeeps).toEqual([]);
	});

	it("persists client-editable account fields and protects server-owned fields", async () => {
		// These fields are accepted from the client and should be persisted.
		const editable = {
			InventoryData: { Items: ["Item1", "Item2"] },
			ItemPermission: 3,
			ArousalSettings: { Enabled: true },
			OnlineSharedSettings: { Online: true },
			Game: "Game",
			LabelColor: "#000000",
			Appearance: ["Item1", "Item2"],
			Reputation: [{ Type: "Dominant", Value: 200 }],
			Description: "My description",
			BlockItems: ["test"],
			LimitedItems: ["test"],
			FavoriteItems: ["test"],
			WhiteList: [bobAccount.MemberNumber],
			BlackList: [bobAccount.MemberNumber],
			FriendList: [bobAccount.MemberNumber],
			Title: "New"
		};

		// Save server-owned values for comparison, then apply the editable update.
		const before = await context.getAccount("ALICE");
		alice.emit("AccountUpdate", editable);
		// Wait until the asynchronous database write is visible before checking all fields.
		await expect.poll(async () => (await context.getAccount("ALICE")).Description)
			.toBe(editable.Description);
		const afterEditableUpdate = await context.getAccount("ALICE");
		for (const [key, value] of Object.entries(editable)) {
			expect(afterEditableUpdate[key]).toEqual(value);
		}

		// Attempt to overwrite fields that must remain controlled by the server.
		alice.emit("AccountUpdate", {
			Name: "Changed",
			AccountName: "CHANGED",
			Password: "CHANGED",
			Email: "changed@example.com",
			Creation: 0,
			LastLogin: 0,
			Pose: ["Invalid"],
			ActivePose: ["Invalid"],
			ChatRoom: "Invalid",
			Inventory: ["Invalid"],
			ID: "Invalid",
			Socket: "Invalid",
			MemberNumber: 1,
			Environment: "invalid",
			Ownership: { Stage: 4 },
			Lovership: [{ Name: "Changed" }],
			Difficulty: 3
		});
		await context.emitAndWait(alice, "AccountQuery", "AccountQueryResult", {
			Query: "EmailStatus"
		});

		// Confirm protected values are unchanged and runtime-only fields were never stored.
		const afterProtectedUpdate = await context.getAccount("ALICE");
		for (const key of [
			"Name",
			"AccountName",
			"Password",
			"Email",
			"Creation",
			"LastLogin",
			"Pose",
			"ActivePose",
			"ChatRoom",
			"Inventory",
			"MemberNumber",
			"Environment",
			"Ownership",
			"Lovership",
			"Difficulty"
		]) {
			expect(afterProtectedUpdate[key]).toEqual(before[key]);
		}
		expect(afterProtectedUpdate).not.toHaveProperty("ID");
		expect(afterProtectedUpdate).not.toHaveProperty("Socket");
	});

	it("enforces the difficulty change window and allows a later change", async () => {
		async function setDifficulty(client, level) {
			const processed = waitFor(client, "AccountQueryResult");
			client.emit("AccountDifficulty", level);
			client.emit("AccountQuery", { Query: "EmailStatus" });
			await processed;
		}

		async function disconnect(client) {
			const disconnected = new Promise(resolve => client.once("disconnect", resolve));
			client.disconnect();
			await disconnected;
		}

		// Invalid levels are ignored, and only the first valid change is allowed in the window.
		for (const level of [-1, 4, 1.5, "2", null, [], {}]) {
			await setDifficulty(alice, level);
		}
		await setDifficulty(alice, 1);
		await setDifficulty(alice, 2);
		await disconnect(alice);

		// Verify the second change was rejected while the seven-day window is active.
		const loginClient = await context.connectClient();
		const unchanged = await context.emitAndWait(loginClient, "AccountLogin", "LoginResponse", {
			AccountName: "ALICE",
			Password: "PASS123"
		});
		expect(unchanged.MemberNumber).toBe(aliceAccount.MemberNumber);
		expect(unchanged.Difficulty.Level).toBe(1);

		// Move the last-change timestamp beyond the window, then retry the change.
		const windowMs = 7 * 24 * 60 * 60 * 1000;
		await context.setAccountDifficultyLastChange("ALICE", Date.now() - windowMs - 1);
		await disconnect(loginClient);

		const expiredWindowClient = await context.connectClient();
		await context.emitAndWait(expiredWindowClient, "AccountLogin", "LoginResponse", {
			AccountName: "ALICE",
			Password: "PASS123"
		});
		await setDifficulty(expiredWindowClient, 2);
		await disconnect(expiredWindowClient);

		// Log in once more to confirm the allowed change was persisted.
		const verificationClient = await context.connectClient();
		const changed = await context.emitAndWait(verificationClient, "AccountLogin", "LoginResponse", {
			AccountName: "ALICE",
			Password: "PASS123"
		});
		expect(changed.Difficulty.Level).toBe(2);
	});
});
